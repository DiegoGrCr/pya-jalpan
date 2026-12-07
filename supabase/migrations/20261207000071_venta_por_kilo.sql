-- =============================================================================
-- 0071 · Adhesivos y boquillas: se venden por BULTO y también por KILO.
--  · productos.kg_por_bulto: si tiene valor, el inventario se lleva en KG y el BULTO es otra unidad
--    de venta (factor = kilos por bulto). Cada una con su precio: «precio» = kilo, «precio_bulto» = bulto.
--  · guardar_producto: cómo se vende (piso / otro, unidad, por kilo) se puede cambiar mientras el producto
--    no tenga ningún uso (ventas, cotizaciones, apartados, recepciones, traspasos, ajustes ni movimientos).
--  · importar_productos: columnas KG X BULTO, PRECIO KG y KG SUELTOS (CANTIDAD = bultos).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.productos add column if not exists kg_por_bulto numeric(12,4) check (kg_por_bulto is null or kg_por_bulto > 0);

create or replace function public.guardar_producto(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := nullif(p->>'id','')::uuid;
  v_ant productos%rowtype;
  v_pres text := coalesce(nullif(p->>'presentacion',''), 'unidad');
  v_nombre text := trim(coalesce(p->>'nombre',''));
  v_marca uuid := marca_por_nombre(p->>'marca');
  v_cat uuid := categoria_por_nombre(p->>'categoria');
  v_formato text := nullif(trim(p->>'formato'),'');
  v_sku text := nullif(upper(trim(p->>'sku')),'');
  v_unidad text := upper(coalesce(nullif(trim(p->>'unidad'),''), 'PIEZA'));
  v_piezas int := nullif(p->>'piezas_por_caja','')::int;
  v_m2 numeric := nullif(p->>'m2_por_caja','')::numeric;
  v_pm2 numeric := nullif(p->>'precio_m2','')::numeric;
  v_lista uuid; v_caja uuid; v_base uuid; v_um2 uuid;
  v_pcaja numeric; v_ppieza numeric; v_precio numeric;
  v_nuevo boolean := v_id is null;
  v_tipo text := coalesce(nullif(p->>'tipo',''), 'producto');
  v_kg numeric := nullif(p->>'kg_por_bulto','')::numeric;   -- 0071: bulto que también se vende por kilo
  v_bulto uuid; v_sin_uso boolean := true; v_cambia_unidad boolean := false;
begin
  perform exigir(v_tipo in ('producto','servicio'), 'Tipo no válido');
  perform exigir(tiene_permiso('editar_productos'), 'No tienes permiso para dar de alta o editar productos');
  perform exigir(v_pres in ('piso','unidad'), 'Presentación no válida');
  perform exigir(coalesce((p->>'iva_tasa')::numeric, 0) in (0, 0.08, 0.16), 'Tasa de IVA no válida');
  select id into v_lista from listas_precios where predeterminada;
  perform exigir(v_lista is not null, 'No hay lista de precios predeterminada');

  if v_pres = 'piso' then
    perform exigir(v_piezas is not null, 'Piso: indica las piezas por caja');
    perform exigir(v_m2 is not null, 'Piso: indica los m² por caja');
    v_unidad := 'PIEZA';
  else
    perform exigir(v_unidad ~ '^[A-Z0-9]{1,10}$', 'Unidad no válida (p. ej. PIEZA, BULTO, KG)');
  end if;

  -- Bulto que también se vende por kilo: el inventario se lleva en KG y el BULTO es otra unidad de venta
  if v_kg is not null then
    perform exigir(v_pres = 'unidad' and v_unidad in ('BULTO','KG'), 'Los kilos por bulto solo aplican a productos que se venden por bulto');
    perform exigir(v_kg > 0, 'Kilos por bulto: número mayor a 0');
    v_unidad := 'KG';
  end if;

  if not v_nuevo then
    select * into v_ant from productos where id = v_id for update;
    perform exigir(v_ant.id is not null, 'Producto no encontrado');
    -- 0071: cómo se vende (presentación / unidad / por kilo) se puede cambiar mientras el producto no tenga ningún uso
    v_sin_uso := not exists (select 1 from movimientos where producto_id = v_id)
             and not exists (select 1 from venta_partidas where producto_id = v_id)
             and not exists (select 1 from cotizacion_partidas where producto_id = v_id)
             and not exists (select 1 from apartado_partidas where producto_id = v_id)
             and not exists (select 1 from entrada_partidas where producto_id = v_id)
             and not exists (select 1 from traspaso_partidas where producto_id = v_id)
             and not exists (select 1 from ajuste_partidas where producto_id = v_id);
    v_cambia_unidad := v_ant.presentacion <> v_pres or v_ant.unidad_base <> v_unidad
                       or (v_ant.kg_por_bulto is null) <> (v_kg is null);
    perform exigir(not v_cambia_unidad or v_sin_uso,
                   'Este producto ya tiene ventas, cotizaciones, apartados o movimientos de inventario: no se puede cambiar cómo se vende; da de alta uno nuevo');
    if not (p ? 'tipo') then v_tipo := v_ant.tipo; end if;
    perform exigir(v_tipo = v_ant.tipo or not exists (select 1 from movimientos where producto_id = v_id),
                   'Este producto ya tiene movimientos de inventario; no se puede cambiar entre producto y servicio');
  end if;

  if v_sku is null then
    v_sku := case when v_nuevo then generar_sku(v_marca, v_cat, v_formato) else v_ant.sku end;
  end if;
  perform exigir(v_sku ~ '^[A-Z0-9][A-Z0-9._/-]{0,39}$', 'SKU no válido: ' || v_sku);
  if length(v_nombre) = 0 then   -- sin descripción: marca + formato + SKU
    v_nombre := concat_ws(' ', (select nombre from marcas where id = v_marca), v_formato, v_sku);
  end if;
  perform exigir(not exists (select 1 from productos where sku = v_sku and id is distinct from v_id), 'Ya existe un producto con el SKU ' || v_sku);
  perform exigir(nullif(trim(p->>'codigo_barras'),'') is null or not exists (
                   select 1 from productos where codigo_barras = trim(p->>'codigo_barras') and id is distinct from v_id),
                 'Ese código de barras ya está en otro producto');

  if v_nuevo then
    insert into productos (sku, codigo_barras, nombre, descripcion, categoria_id, marca_id, tipo, imagen_url, activo,
                           unidad_base, clave_sat_prodserv, clave_sat_unidad, iva_tasa, permite_fraccion,
                           formato, presentacion, piezas_por_caja, m2_por_caja, precio_m2, comentarios, nombre_libre, precio_libre, kg_por_bulto)
    values (v_sku, nullif(trim(p->>'codigo_barras'),''), v_nombre, nullif(trim(p->>'descripcion'),''), v_cat, v_marca,
            v_tipo, nullif(trim(p->>'imagen_url'),''), coalesce((p->>'activo')::boolean, true),
            v_unidad, coalesce(nullif(trim(p->>'clave_sat_prodserv'),''), case when v_pres = 'piso' then '30161602' else '01010101' end),
            case v_unidad when 'PIEZA' then 'H87' when 'KG' then 'KGM' when 'LITRO' then 'LTR' when 'METRO' then 'MTR'
                          when 'M2' then 'MTK' when 'ROLLO' then 'XRO' when 'BULTO' then 'XBG' when 'CAJA' then 'XBX'
                          when 'SERVICIO' then 'E48' when 'VIAJE' then 'E48' else 'H87' end,
            coalesce((p->>'iva_tasa')::numeric, 0), coalesce((p->>'permite_fraccion')::boolean, v_unidad in ('KG','LITRO','METRO','M2')),
            v_formato, v_pres, v_piezas, v_m2, v_pm2, nullif(trim(p->>'comentarios'),''),
            coalesce((p->>'nombre_libre')::boolean, false), coalesce((p->>'precio_libre')::boolean, false), v_kg)
    returning id into v_id;   -- el trigger crea la unidad base
  else
    update productos set sku = v_sku, codigo_barras = nullif(trim(p->>'codigo_barras'),''), nombre = v_nombre,
           descripcion = nullif(trim(p->>'descripcion'),''), categoria_id = v_cat, marca_id = v_marca,
           imagen_url = coalesce(nullif(trim(p->>'imagen_url'),''), imagen_url),
           activo = coalesce((p->>'activo')::boolean, activo),
           clave_sat_prodserv = coalesce(nullif(trim(p->>'clave_sat_prodserv'),''), clave_sat_prodserv),
           iva_tasa = coalesce((p->>'iva_tasa')::numeric, iva_tasa),
           formato = v_formato, piezas_por_caja = v_piezas, m2_por_caja = v_m2,
           precio_m2 = case when v_pres = 'piso' then coalesce(v_pm2, precio_m2) end,
           presentacion = v_pres, unidad_base = v_unidad, kg_por_bulto = v_kg,
           clave_sat_unidad = case when v_cambia_unidad then case v_unidad when 'PIEZA' then 'H87' when 'KG' then 'KGM' when 'LITRO' then 'LTR' when 'METRO' then 'MTR'
                                when 'M2' then 'MTK' when 'ROLLO' then 'XRO' when 'BULTO' then 'XBG' when 'CAJA' then 'XBX'
                                when 'SERVICIO' then 'E48' when 'VIAJE' then 'E48' else 'H87' end else clave_sat_unidad end,
           permite_fraccion = case when v_cambia_unidad then v_unidad in ('KG','LITRO','METRO','M2') else permite_fraccion end,
           comentarios = nullif(trim(p->>'comentarios'),''), tipo = v_tipo,
           nombre_libre = coalesce((p->>'nombre_libre')::boolean, nombre_libre),
           precio_libre = coalesce((p->>'precio_libre')::boolean, precio_libre), actualizado_en = now()
     where id = v_id;
  end if;

  -- 0071: si cambió cómo se vende (sin uso), la unidad base toma el nuevo nombre y se quitan las que ya no aplican
  if not v_nuevo and v_cambia_unidad then
    update unidades_venta set nombre = v_unidad, factor = 1,
           clave_sat_unidad = (select clave_sat_unidad from productos where id = v_id)
     where producto_id = v_id and es_base;
    delete from unidades_venta where producto_id = v_id and not es_base
       and ((v_pres <> 'piso' and nombre in ('CAJA','M2')) or (v_kg is null and nombre = 'BULTO'));
  end if;

  select id into v_base from unidades_venta where producto_id = v_id and es_base;

  if v_pres = 'piso' then
    insert into unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
    values (v_id, 'CAJA', v_piezas, false, 'XBX', 1)
    on conflict (producto_id, nombre) do update set factor = excluded.factor, activa = true
    returning id into v_caja;
    -- M2: se vende por metro cuadrado; factor = piezas por m² (la cantidad se ajusta a piezas completas)
    insert into unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
    values (v_id, 'M2', v_piezas / v_m2, false, 'MTK', 3)
    on conflict (producto_id, nombre) do update set factor = excluded.factor, activa = true
    returning id into v_um2;
    update unidades_venta set orden = 2 where id = v_base;
    -- Precios: capturados, o calculados desde el precio por m²
    v_pcaja  := coalesce(nullif(p->>'precio_caja','')::numeric, v_m2 * v_pm2);   -- sin redondear (ver 0016)
    -- Pieza = área de la pieza (m² por caja ÷ piezas) × precio m², sin redondear; si la caja se capturó a mano, caja ÷ piezas
    v_ppieza := coalesce(nullif(p->>'precio_pieza','')::numeric,
                         case when nullif(p->>'precio_caja','') is null and v_pm2 is not null
                              then v_m2 / v_piezas * v_pm2 else v_pcaja / v_piezas end);
    -- Sin precio: el producto se da de alta igual (se captura después); si ya tenía, se conserva
    if v_pcaja is not null then
      perform exigir(v_pcaja >= 0 and v_ppieza >= 0, 'El precio no puede ser negativo');
      insert into precios (lista_id, unidad_venta_id, precio)
      values (v_lista, v_caja, v_pcaja), (v_lista, v_base, v_ppieza), (v_lista, v_um2, coalesce(v_pm2, v_pcaja / v_m2))
      on conflict (lista_id, unidad_venta_id) do update set precio = excluded.precio, actualizado_en = now();
    end if;
  else
    v_precio := nullif(p->>'precio','')::numeric;
    if v_precio is not null then
      perform exigir(v_precio >= 0, 'El precio no puede ser negativo');
      insert into precios (lista_id, unidad_venta_id, precio) values (v_lista, v_base, v_precio)
      on conflict (lista_id, unidad_venta_id) do update set precio = excluded.precio, actualizado_en = now();
    end if;
    -- 0071: el BULTO con su propio precio; el precio de arriba es el del kilo
    if v_kg is not null then
      insert into unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
      values (v_id, 'BULTO', v_kg, false, 'XBG', 1)
      on conflict (producto_id, nombre) do update set factor = excluded.factor, activa = true
      returning id into v_bulto;
      update unidades_venta set orden = 2 where id = v_base;
      if nullif(p->>'precio_bulto','') is not null then
        perform exigir((p->>'precio_bulto')::numeric >= 0, 'El precio no puede ser negativo');
        insert into precios (lista_id, unidad_venta_id, precio) values (v_lista, v_bulto, (p->>'precio_bulto')::numeric)
        on conflict (lista_id, unidad_venta_id) do update set precio = excluded.precio, actualizado_en = now();
      end if;
    end if;
  end if;

  perform registrar_bitacora(case when v_nuevo then 'crear' else 'actualizar' end, 'productos', v_id::text,
                             case when v_nuevo then null else to_jsonb(v_ant) end, p);
  return jsonb_build_object('producto_id', v_id, 'sku', v_sku, 'nuevo', v_nuevo);
end $$;

create or replace function public.importar_productos(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  f jsonb; r jsonb; v_id uuid; v_fila text; v_cant numeric; v_base uuid;
  v_creados int := 0; v_actualizados int := 0; v_partidas jsonb := '[]'; v_ajuste jsonb; v_res jsonb := '[]';
begin
  perform exigir(tiene_permiso('editar_productos'), 'No tienes permiso para dar de alta o editar productos');
  perform exigir(length(coalesce(p->>'idempotency_key','')) >= 8, 'Falta la clave de idempotencia');
  perform pg_advisory_xact_lock(hashtextextended('importar:' || (p->>'idempotency_key'), 0));
  if exists (select 1 from bitacora where accion = 'importar' and entidad = 'productos' and entidad_id = p->>'idempotency_key') then
    return jsonb_build_object('repetida', true);
  end if;
  perform exigir(jsonb_typeof(p->'filas') = 'array' and jsonb_array_length(p->'filas') between 1 and 5000, 'La importación debe tener de 1 a 5000 filas');

  for f in select * from jsonb_array_elements(p->'filas') loop
    v_fila := coalesce(f->>'fila', '?');
    -- 0071: con KG X BULTO, PRECIO es el del bulto y PRECIO KG el del kilo (si no viene ya separado)
    if nullif(f->>'kg_por_bulto','') is not null and not (f ? 'precio_bulto') then
      f := f || jsonb_build_object('precio_bulto', f->'precio', 'precio', f->'precio_kg');
    end if;
    begin
      select pr.id into v_id from productos pr
       where (nullif(trim(f->>'sku'),'') is not null and pr.sku = upper(trim(f->>'sku')))
          or (nullif(trim(f->>'sku'),'') is null
              and lower(pr.nombre) = lower(trim(f->>'nombre'))
              and pr.marca_id is not distinct from (select id from marcas where lower(nombre) = lower(nullif(trim(f->>'marca'),'')))
              and coalesce(lower(pr.formato),'') = coalesce(lower(nullif(trim(f->>'formato'),'')),''))
       limit 1;
      r := guardar_producto(case when v_id is null then f - 'id' else f || jsonb_build_object('id', v_id) end);
    exception when others then
      raise exception 'Fila %: %', v_fila, sqlerrm;
    end;
    v_res := v_res || jsonb_build_object('fila', f->'fila', 'sku', r->>'sku', 'producto_id', r->>'producto_id', 'nuevo', (r->>'nuevo')::boolean);

    if (r->>'nuevo')::boolean then
      v_creados := v_creados + 1;
      -- existencia inicial en unidad base: pisos = cajas × piezas + sueltas; otros = cantidad
      v_cant := case when f->>'presentacion' = 'piso'
                     then coalesce(nullif(f->>'cajas','')::numeric, 0) * (f->>'piezas_por_caja')::numeric
                          + coalesce(nullif(f->>'piezas_sueltas','')::numeric, 0)
                     when nullif(f->>'kg_por_bulto','') is not null   -- 0071: bultos completos + kilos sueltos
                     then coalesce(nullif(f->>'cantidad','')::numeric, 0) * (f->>'kg_por_bulto')::numeric
                          + coalesce(nullif(f->>'kg_sueltos','')::numeric, 0)
                     else coalesce(nullif(f->>'cantidad','')::numeric, 0) end;
      if v_cant <> 0 then
        perform exigir(nullif(p->>'almacen_id','') is not null, 'Elige el almacén para cargar las existencias');
        select id into v_base from unidades_venta where producto_id = (r->>'producto_id')::uuid and es_base;
        v_partidas := v_partidas || jsonb_build_object('producto_id', r->>'producto_id', 'unidad_venta_id', v_base, 'cantidad', v_cant);
      end if;
    else
      v_actualizados := v_actualizados + 1;
    end if;
  end loop;

  if jsonb_array_length(v_partidas) > 0 then
    v_ajuste := registrar_ajuste(jsonb_build_object('almacen_id', p->>'almacen_id', 'motivo', 'Inventario inicial (importación de productos)',
                  'origen', 'inventario_inicial', 'idempotency_key', 'imp-' || (p->>'idempotency_key'), 'partidas', v_partidas));
  end if;

  perform registrar_bitacora('importar', 'productos', p->>'idempotency_key', null,
          jsonb_build_object('creados', v_creados, 'actualizados', v_actualizados, 'almacen_id', p->>'almacen_id'));
  return jsonb_build_object('creados', v_creados, 'actualizados', v_actualizados,
                            'con_existencia', jsonb_array_length(v_partidas), 'ajuste', v_ajuste, 'productos', v_res, 'repetida', false);
end $$;

revoke execute on function public.guardar_producto(jsonb), public.importar_productos(jsonb) from public, anon;
grant execute on function public.guardar_producto(jsonb), public.importar_productos(jsonb) to authenticated;

commit;
