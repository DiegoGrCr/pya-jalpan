-- =============================================================================
-- Recepción de mercancía: identificador del documento que llega.
--   referencia_tipo: 'codigo_marca' (código que trae el documento de la marca) | 'folio_fiscal' (UUID del SAT)
--                    | 'generico' (el documento no trae ninguno: el sistema asigna GEN-{sucursal}-{AAMMDD}-{folio})
--   referencia: el código / folio (en mayúsculas).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.entradas add column if not exists referencia_tipo text check (referencia_tipo in ('codigo_marca','folio_fiscal','generico'));
alter table public.entradas add column if not exists referencia text;
create index if not exists entradas_referencia on public.entradas (referencia);

create or replace function public.registrar_entrada(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_almacen almacenes%rowtype; v_id uuid; v_serie text; v_folio bigint;
  r record; v_antes numeric; v_costo_base numeric; v_cant_base numeric;
  v_prod productos%rowtype; v_existente uuid; v_pend record; v_usar numeric; v_restante numeric; v_total numeric := 0;
  v_ref_tipo text := coalesce(nullif(p->>'referencia_tipo',''), 'generico'); v_ref text := nullif(upper(trim(p->>'referencia')), ''); v_suc_cod text;
  v_sub numeric := 0; v_iva numeric := 0; v_desc numeric := greatest(coalesce(nullif(p->>'descuento','')::numeric, 0), 0); v_k numeric := 1;
begin
  select id into v_existente from entradas where idempotency_key = p->>'idempotency_key';
  if v_existente is not null then
    return jsonb_build_object('entrada_id', v_existente, 'repetida', true);
  end if;

  select * into v_almacen from almacenes where id = (p->>'almacen_id')::uuid;
  perform exigir(v_almacen.id is not null, 'Almacén no encontrado');
  perform exigir(opera_almacen(v_almacen.id), 'No puedes registrar entradas en este almacén');
  perform exigir(tiene_permiso('recibir_mercancia'), 'No tienes permiso para registrar entradas');
  perform exigir(jsonb_array_length(coalesce(p->'partidas','[]')) > 0, 'La entrada no tiene partidas');
  perform exigir(coalesce(nullif(p->>'tipo_documento',''), 'factura') in ('factura','remision','otro'), 'Tipo de documento no válido');
  -- Identificador del documento: código de marca, folio fiscal (UUID del SAT) o código genérico (lo asigna el sistema)
  perform exigir(v_ref_tipo in ('codigo_marca','folio_fiscal','generico'), 'Identificador del documento no válido');
  perform exigir(v_ref_tipo = 'generico' or v_ref is not null,
                 case when v_ref_tipo = 'folio_fiscal' then 'Escribe el folio fiscal (UUID) del documento' else 'Escribe el código de marca del documento' end);
  perform exigir(v_ref_tipo <> 'folio_fiscal' or v_ref ~ '^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$',
                 'El folio fiscal debe tener 36 caracteres: 8-4-4-4-12 (p. ej. 1A2B3C4D-1234-5678-9ABC-1234567890AB)');
  -- Subtotal antes del descuento, para repartirlo en el costo de cada renglón
  select coalesce(sum(round((x->>'cantidad')::numeric * (x->>'costo_unitario')::numeric, 2)), 0) into v_sub from jsonb_array_elements(p->'partidas') x;
  perform exigir(v_desc <= v_sub, 'El descuento es mayor al subtotal');
  if v_sub > 0 then v_k := (v_sub - v_desc) / v_sub; end if;
  perform exigir(nullif(p->>'proveedor_id','') is null or exists (select 1 from proveedores where id = (p->>'proveedor_id')::uuid),
                 'Proveedor no válido');
  perform exigir(not exists (select 1 from jsonb_array_elements(p->'partidas') x join productos pr on pr.id = (x->>'producto_id')::uuid
                              where pr.tipo <> 'producto'),
                 'Los servicios y conceptos no se reciben en inventario');

  perform bloquear_existencias((select jsonb_agg(jsonb_build_object('producto_id', x->>'producto_id', 'almacen_id', v_almacen.id))
                                  from jsonb_array_elements(p->'partidas') x));

  -- Si la sucursal no tiene serie de entradas, se crea (código de sucursal + E)
  insert into series (sucursal_id, tipo_documento, prefijo)
  select v_almacen.sucursal_id, 'entrada', su.codigo || 'E' from sucursales su
   where su.id = v_almacen.sucursal_id
     and not exists (select 1 from series where sucursal_id = v_almacen.sucursal_id and tipo_documento = 'entrada' and activa)
  on conflict do nothing;
  select s.serie, s.folio into v_serie, v_folio from siguiente_folio(v_almacen.sucursal_id, 'entrada') s;
  if v_ref_tipo = 'generico' then
    select codigo into v_suc_cod from sucursales where id = v_almacen.sucursal_id;
    v_ref := format('GEN-%s-%s-%s', v_suc_cod, to_char(now() at time zone 'America/Mexico_City', 'YYMMDD'), v_folio);
  end if;
  insert into entradas (sucursal_id, almacen_id, proveedor_id, serie, folio, documento_proveedor, usuario_id, comentarios, idempotency_key,
                        tipo_documento, fecha_documento, dias_credito, referencia_tipo, referencia)
  values (v_almacen.sucursal_id, v_almacen.id, nullif(p->>'proveedor_id','')::uuid, v_serie, v_folio,
          nullif(trim(p->>'documento_proveedor'), ''), auth.uid(), nullif(trim(p->>'comentarios'), ''), p->>'idempotency_key',
          coalesce(nullif(p->>'tipo_documento',''), 'factura'), nullif(p->>'fecha_documento','')::date,
          coalesce(nullif(p->>'dias_credito','')::int, (select dias_credito from proveedores where id = nullif(p->>'proveedor_id','')::uuid), 0),
          v_ref_tipo, v_ref)
  returning id into v_id;

  for r in
    select (x->>'producto_id')::uuid producto_id, (x->>'unidad_venta_id')::uuid unidad_venta_id,
           (x->>'cantidad')::numeric cantidad, (x->>'costo_unitario')::numeric costo_unitario, x->>'lote' lote,
           coalesce(nullif(x->>'iva_tasa','')::numeric, 0) iva_tasa,
           u.factor, u.producto_id as u_producto
      from jsonb_array_elements(p->'partidas') x
      join unidades_venta u on u.id = (x->>'unidad_venta_id')::uuid
  loop
    perform exigir(r.u_producto = r.producto_id, 'La unidad no corresponde al producto');
    perform exigir(r.cantidad > 0 and r.costo_unitario >= 0, 'Cantidad o costo inválido');
    perform exigir(r.iva_tasa in (0, 0.08, 0.16), 'Tasa de IVA no válida');
    v_cant_base := round(r.cantidad * r.factor, 6);
    -- costo por unidad base, sin IVA y con el descuento global repartido
    v_costo_base := round(r.costo_unitario * v_k / r.factor, 6);
    v_iva := v_iva + round(r.cantidad * r.costo_unitario * v_k * r.iva_tasa, 2);

    insert into entrada_partidas (entrada_id, producto_id, unidad_venta_id, cantidad, factor, cantidad_base, costo_unitario, lote, iva_tasa)
    values (v_id, r.producto_id, r.unidad_venta_id, r.cantidad, r.factor, v_cant_base, r.costo_unitario, r.lote, r.iva_tasa);

    v_antes := mover_inventario(r.producto_id, v_almacen.id, v_cant_base, 'entrada', 'entrada', v_id, v_costo_base);

    -- Costo promedio ponderado: solo la existencia positiva previa pondera
    select * into v_prod from productos where id = r.producto_id for update;
    if v_prod.costo_metodo = 'promedio' then
      update productos set
        costo_promedio = round((greatest(v_antes,0) * v_prod.costo_promedio + v_cant_base * v_costo_base)
                               / nullif(greatest(v_antes,0) + v_cant_base, 0), 6),
        ultimo_costo = v_costo_base, actualizado_en = now()
      where id = r.producto_id;
    else
      update productos set ultimo_costo = v_costo_base, actualizado_en = now() where id = r.producto_id;
    end if;

    -- Corrige el costo de lo vendido sin existencia (FIFO)
    v_restante := v_cant_base;
    for v_pend in
      select * from costo_pendiente
       where producto_id = r.producto_id and almacen_id = v_almacen.id and cantidad_pendiente > 0
       order by id for update
    loop
      exit when v_restante <= 0;
      v_usar := least(v_restante, v_pend.cantidad_pendiente);
      insert into ajustes_costo_venta (venta_partida_id, entrada_id, cantidad, costo_usado, costo_real, diferencia)
      values (v_pend.venta_partida_id, v_id, v_usar, v_pend.costo_usado, v_costo_base,
              round((v_costo_base - v_pend.costo_usado) * v_usar, 2));
      update costo_pendiente set cantidad_pendiente = cantidad_pendiente - v_usar where id = v_pend.id;
      v_restante := v_restante - v_usar;
    end loop;
  end loop;

  v_total := v_sub - v_desc + v_iva;
  update entradas set subtotal = v_sub, descuento = v_desc, iva = v_iva, total = v_total where id = v_id;
  perform registrar_bitacora('crear', 'entradas', v_id::text, null, jsonb_build_object('total', v_total, 'documento', p->>'documento_proveedor'));
  return jsonb_build_object('entrada_id', v_id, 'serie', v_serie, 'folio', v_folio, 'total', v_total, 'repetida', false);
end $$;

revoke execute on function public.registrar_entrada(jsonb) from public, anon;
grant execute on function public.registrar_entrada(jsonb) to authenticated;

commit;
