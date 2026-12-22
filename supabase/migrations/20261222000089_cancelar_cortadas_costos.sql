-- =============================================================================
-- 0089 · Cancelar ventas ya cortadas y protección de costos
--  A) Cancelar una venta cuyo pago ya entró en un corte de caja CERRADO:
--     * pagos_cortados(venta): dinero de la venta que ya quedó en cortes cerrados, por forma de pago.
--     * cancelar_venta(venta, motivo, devolver): si hay dinero cortado hay que indicar si se le regresó al cliente.
--         devolver = true  → la salida se registra en el corte EN CURSO («Cancelación de ventas de cortes anteriores»),
--                            en la misma forma en que pagó;
--         devolver = false → no hubo salida de dinero (p. ej. la nota se capturó dos veces).
--       El corte cerrado no se toca. Si el pago está en el corte en curso, funciona como siempre.
--     * Una venta cancelada desaparece de los reportes con sus pagos; ahora también con sus devoluciones de dinero
--       (tablero, resumen contable y efectivo por mes), para no restarlas dos veces.
--  B) Costos: solo con permiso «ver_costos» (al recibir mercancía, también con «recibir_mercancia»).
--     * Se quita la lectura directa de las columnas de costo; los reportes las leen con funciones que revisan el permiso.
--     * Las recepciones (traen precios de compra) solo las ve quien recibe mercancía o ve costos.
--     OJO: productos, movimientos y venta_partidas quedan con permiso POR COLUMNA. Al agregarles una columna nueva:
--          grant select (columna) on public.tabla to authenticated;
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

-- ---------- A) Cancelaciones ----------
alter table public.venta_devoluciones add column if not exists por_cancelacion boolean not null default false;

create or replace function public.pagos_cortados(p_venta uuid)
returns table (forma text, importe numeric) language plpgsql stable security definer set search_path = public as $$
declare v ventas%rowtype; v_resta numeric; r record; v_toma numeric;
begin
  select * into v from ventas where id = p_venta;
  if v.id is null or not ve_sucursal(v.sucursal_id) then return; end if;
  -- lo cobrado menos lo ya devuelto dentro de cortes cerrados
  select coalesce((select sum(pg.importe) from venta_pagos pg where pg.venta_id = v.id and pg.forma not in ('saldo_favor','anticipo')
                     and exists (select 1 from cortes_caja k where k.sucursal_id = v.sucursal_id and pg.fecha > k.desde and pg.fecha <= k.hasta)), 0)
       - coalesce((select sum(d.importe) from venta_devoluciones d where d.venta_id = v.id
                     and exists (select 1 from cortes_caja k where k.sucursal_id = v.sucursal_id and d.fecha > k.desde and d.fecha <= k.hasta)), 0)
    into v_resta;
  for r in select pg.forma f, sum(pg.importe) i from venta_pagos pg where pg.venta_id = v.id and pg.forma not in ('saldo_favor','anticipo')
              and exists (select 1 from cortes_caja k where k.sucursal_id = v.sucursal_id and pg.fecha > k.desde and pg.fecha <= k.hasta)
            group by pg.forma order by pg.forma = 'efectivo', pg.forma
  loop
    v_toma := least(r.i, v_resta);
    exit when v_toma <= 0;
    forma := r.f; importe := v_toma; v_resta := v_resta - v_toma;
    return next;
  end loop;
end $$;

drop function if exists public.cancelar_venta(uuid, text);
create or replace function public.cancelar_venta(p_venta uuid, p_motivo text, p_devolver boolean default null)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v ventas%rowtype; m record; v_cortado numeric;
begin
  select * into v from ventas where id = p_venta for update;
  perform exigir(v.id is not null, 'Venta no encontrada');
  perform exigir(opera_sucursal(v.sucursal_id), 'No puedes cancelar ventas de esta sucursal');
  perform exigir(tiene_permiso('cancelar_ventas'), 'No tienes permiso para cancelar ventas');
  perform exigir(v.estado = 'confirmada', 'La venta ya está cancelada');
  perform exigir(length(trim(coalesce(p_motivo,''))) > 0, 'El motivo es obligatorio');
  perform exigir(v.factura_uuid is null, 'La venta está facturada: cancela el CFDI o emite nota de crédito primero');
  perform exigir(not exists (select 1 from devoluciones_producto where venta_id = v.id),
                 'La venta tiene devoluciones registradas; ya no se puede cancelar');

  -- Que no se cierre un corte a la mitad de la cancelación
  perform pg_advisory_xact_lock(hashtextextended('corte:' || v.sucursal_id::text, 0));
  select coalesce(sum(importe), 0) into v_cortado from pagos_cortados(v.id);
  if v_cortado > 0 then
    perform exigir(p_devolver is not null,
      format('El pago de esta venta (%s) ya está en un corte de caja cerrado: indica si se le regresó el dinero al cliente', to_char(v_cortado, 'FM$999,999,990.00')));
    if p_devolver then
      insert into venta_devoluciones (venta_id, forma, importe, motivo, usuario_id, por_cancelacion)
      select v.id, c.forma, c.importe, 'Cancelación de la venta', auth.uid(), true from pagos_cortados(v.id) c;
    else
      -- lo que ya se había devuelto en el corte en curso sí salió de la caja: se conserva
      update venta_devoluciones d set por_cancelacion = true where d.venta_id = v.id
         and not exists (select 1 from cortes_caja k where k.sucursal_id = v.sucursal_id and d.fecha > k.desde and d.fecha <= k.hasta);
    end if;
  end if;

  perform bloquear_existencias((select coalesce(jsonb_agg(jsonb_build_object('producto_id', producto_id, 'almacen_id', almacen_id)), '[]')
                                  from movimientos where documento_tipo = 'venta' and documento_id = v.id));
  for m in select producto_id, almacen_id, cantidad, costo_unitario from movimientos
            where documento_tipo = 'venta' and documento_id = v.id and tipo = 'venta' order by id
  loop
    perform mover_inventario(m.producto_id, m.almacen_id, -m.cantidad, 'cancelacion_venta', 'venta', v.id,
                             m.costo_unitario, p_motivo);
  end loop;

  -- El saldo a favor que se usó para pagar esta venta regresa al cliente
  if exists (select 1 from venta_pagos where venta_id = v.id and forma = 'saldo_favor') then
    perform mover_saldo_favor(v.cliente_id, (select sum(importe) from venta_pagos where venta_id = v.id and forma = 'saldo_favor'), v.id,
                              format('Cancelación de la venta %s%s', v.serie, v.folio));
  end if;

  update costo_pendiente set cantidad_pendiente = 0
   where venta_partida_id in (select id from venta_partidas where venta_id = v.id);
  update ventas set estado = 'cancelada', saldo = 0, cancelada_en = now(), cancelada_por = auth.uid(),
                    motivo_cancelacion = p_motivo
   where id = v.id;
  if v.cotizacion_id is not null then
    -- La cotización queda ligada a una venta cancelada; no se reabre automáticamente
    null;
  end if;
  perform registrar_bitacora('cancelar', 'ventas', v.id::text, to_jsonb(v), jsonb_build_object('motivo', p_motivo, 'dinero_cortado', v_cortado, 'devuelto', case when v_cortado > 0 then p_devolver end));
end $function$;

-- El corte cuenta las salidas por cancelación; las devoluciones de una venta cancelada en el mismo corte ya no (tampoco sus pagos)
create or replace function public.corte_resumen(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_suc uuid := (p->>'sucursal_id')::uuid; v_desde timestamptz; v_hasta timestamptz := now(); v_ultimo timestamptz; v_lim timestamptz; v_ent jsonb; v_sal jsonb; v_ret jsonb;
        v_total numeric; v_efectivo numeric; v_gas jsonb; v_ven jsonb; v_dsv jsonb; v_inicial numeric; v_auto boolean; v_ing jsonb;
begin
  perform exigir(ve_sucursal(v_suc), 'No puedes ver el corte de esta sucursal');
  select max(hasta) into v_ultimo from cortes_caja where sucursal_id = v_suc;
  if nullif(p->>'desde', '') is not null then
    -- inicio elegido: 00:00 de ese día (hora del centro), nunca antes de que termine el último corte
    v_desde := greatest((p->>'desde')::date::timestamp at time zone 'America/Mexico_City', coalesce(v_ultimo, '-infinity'));
  else
    -- por omisión: donde terminó el último corte; primer corte: desde la primera venta (un segundo antes)
    v_desde := coalesce(v_ultimo, (select least(coalesce(min(fecha), now()), now()) - interval '1 second' from ventas where sucursal_id = v_suc));
  end if;
  if nullif(p->>'hasta', '') is not null then
    -- fin elegido: fin de ese día, sin pasar de ahora
    v_hasta := least(((p->>'hasta')::date + 1)::timestamp at time zone 'America/Mexico_City' - interval '1 microsecond', now());
  end if;
  perform exigir(v_hasta > v_desde, 'La fecha final debe ser posterior al inicio del corte');
  -- Efectivo inicial en caja: el que se escriba; si no, lo que se contó al cerrar el corte anterior (0 en el primero)
  v_auto := nullif(trim(coalesce(p->>'efectivo_inicial', '')), '') is null;
  if v_auto then
    v_inicial := coalesce((select efectivo_contado from cortes_caja where sucursal_id = v_suc order by hasta desc limit 1), 0);
  else
    v_inicial := round((p->>'efectivo_inicial')::numeric, 2);
    perform exigir(v_inicial >= 0, 'El efectivo inicial no puede ser negativo');
  end if;

  -- retiros/gastos: los de su fecha en el periodo; en el primer corte sin inicio elegido, todos los anteriores
  v_lim := case when v_ultimo is null and nullif(p->>'desde', '') is null then '-infinity'::timestamptz else v_desde end;

  -- Entradas de dinero por concepto y forma
  with e as (
    select 'Ventas y pagos' concepto, pg.forma, pg.importe
      from venta_pagos pg join ventas v on v.id = pg.venta_id
     where v.sucursal_id = v_suc and v.estado = 'confirmada' and pg.forma not in ('saldo_favor','anticipo')
       and pg.fecha > v_desde and pg.fecha <= v_hasta
    union all
    select 'Apartados (anticipos y abonos)', ap.forma, ap.importe
      from apartado_pagos ap join apartados a on a.id = ap.apartado_id
     where a.sucursal_id = v_suc and ap.tipo in ('anticipo','abono') and ap.fecha > v_desde and ap.fecha <= v_hasta
    union all
    select 'Abonos a saldo a favor', m.forma, m.importe
      from saldo_favor_movimientos m
     where m.sucursal_id = v_suc and m.forma is not null and m.importe > 0 and m.fecha > v_desde and m.fecha <= v_hasta
  )
  select coalesce(jsonb_agg(jsonb_build_object('concepto', concepto, 'forma', forma, 'importe', importe)), '[]')
    into v_ent from (select concepto, forma, sum(importe) importe from e group by concepto, forma order by concepto, forma) x;

  -- Devoluciones sin venta en el sistema (p. ej. notas del sistema anterior): se registran en el corte
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'fecha', d.fecha, 'importe', d.importe, 'concepto', d.concepto, 'forma', d.forma,
                  'referencia', d.referencia, 'cliente', d.cliente, 'usuario', (select nombre from perfiles where user_id = d.usuario_id)) order by d.fecha), '[]')
    into v_dsv from retiros_caja d where d.sucursal_id = v_suc and d.corte_id is null and not d.cancelado and d.tipo = 'devolucion'
                                and d.fecha > v_lim and d.fecha <= v_hasta;

  -- Salidas: devoluciones de dinero (ventas, apartados y sin venta)
  with s as (
    select case when d.por_cancelacion then 'Cancelación de ventas de cortes anteriores' else 'Devoluciones de ventas' end concepto, d.forma, d.importe
      from venta_devoluciones d join ventas v on v.id = d.venta_id
     where v.sucursal_id = v_suc and (v.estado = 'confirmada' or d.por_cancelacion) and d.fecha > v_desde and d.fecha <= v_hasta
    union all
    select 'Devoluciones de apartados', ap.forma, ap.importe
      from apartado_pagos ap join apartados a on a.id = ap.apartado_id
     where a.sucursal_id = v_suc and ap.tipo = 'devolucion' and ap.fecha > v_desde and ap.fecha <= v_hasta
    union all
    select 'Devoluciones sin venta', x->>'forma', (x->>'importe')::numeric from jsonb_array_elements(v_dsv) x
  )
  select coalesce(jsonb_agg(jsonb_build_object('concepto', concepto, 'forma', forma, 'importe', importe)), '[]')
    into v_sal from (select concepto, forma, sum(importe) importe from s group by concepto, forma order by concepto, forma) x;

  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'fecha', r.fecha, 'importe', r.importe, 'concepto', r.concepto,
                  'serie', r.serie, 'folio', r.folio, 'recibi_de', r.recibi_de, 'dado_a', r.dado_a,
                  'usuario', (select nombre from perfiles where user_id = r.usuario_id)) order by r.fecha), '[]')
    into v_ret from retiros_caja r where r.sucursal_id = v_suc and r.corte_id is null and not r.cancelado and r.tipo = 'retiro'
                                and r.fecha > v_lim and r.fecha <= v_hasta;

  -- Ingresos de efectivo a la caja (p. ej. cambio en monedas y billetes chicos): suman al efectivo esperado, no son venta
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'fecha', i.fecha, 'importe', i.importe, 'concepto', i.concepto, 'recibi_de', i.recibi_de,
                  'usuario', (select nombre from perfiles where user_id = i.usuario_id)) order by i.fecha), '[]')
    into v_ing from retiros_caja i where i.sucursal_id = v_suc and i.corte_id is null and not i.cancelado and i.tipo = 'ingreso'
                                and i.fecha > v_lim and i.fecha <= v_hasta;

  -- Gastos del corte (cualquier forma de pago; los de efectivo salen de la caja)
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'fecha', g.fecha, 'importe', g.importe, 'concepto', g.concepto, 'categoria', g.categoria,
                  'forma', g.forma, 'proveedor', g.proveedor, 'usuario', (select nombre from perfiles where user_id = g.usuario_id)) order by g.fecha), '[]')
    into v_gas from retiros_caja g where g.sucursal_id = v_suc and g.corte_id is null and not g.cancelado and g.tipo = 'gasto'
                                and g.fecha > v_lim and g.fecha <= v_hasta;

  v_ven := corte_ventas_periodo(v_suc, v_desde, v_hasta);

  v_total := coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ent) x), 0)
           - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_sal) x), 0);
  v_efectivo := v_inicial
              + coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ing) x), 0)
              + coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ent) x where x->>'forma' = 'efectivo'), 0)
              - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_sal) x where x->>'forma' = 'efectivo'), 0)
              - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ret) x), 0)
              - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x where x->>'forma' = 'efectivo'), 0);

  return jsonb_build_object('sucursal_id', v_suc, 'desde', v_desde, 'hasta', v_hasta, 'ultimo_corte', v_ultimo, 'entradas', v_ent, 'salidas', v_sal, 'retiros', v_ret,
    'retirado', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ret) x), 0),
    'gastos', v_gas, 'ventas', v_ven, 'devoluciones_sin_venta', v_dsv, 'ingresos', v_ing,
    'ingresado', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ing) x), 0),
    'gastado', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x), 0),
    'gastado_efectivo', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x where x->>'forma' = 'efectivo'), 0),
    'neto', v_total - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x), 0),
    'total_general', v_total, 'efectivo_esperado', v_efectivo, 'efectivo_inicial', v_inicial, 'inicial_automatico', v_auto,
    'por_forma', (select coalesce(jsonb_object_agg(forma, total), '{}') from (
        select forma, sum(case when signo then importe else -importe end) total from (
          select (x->>'forma') forma, (x->>'importe')::numeric importe, true signo from jsonb_array_elements(v_ent) x
          union all select (x->>'forma'), (x->>'importe')::numeric, false from jsonb_array_elements(v_sal) x) z group by forma) y));
end $function$;

create or replace function public.efectivo_mes(p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with
  par as (select nullif(p->>'sucursal_id','')::uuid suc,
                 (date_trunc('month', now() at time zone 'America/Mexico_City') - interval '23 months')::date inicio),
  meses as (select to_char(m, 'YYYY-MM') mes from par, generate_series(par.inicio, par.inicio + interval '23 months', interval '1 month') m),
  mov as (
    select pg.fecha, pg.importe, 'entro' clase from venta_pagos pg join ventas v on v.id = pg.venta_id, par
     where pg.forma = 'efectivo' and v.estado = 'confirmada' and (par.suc is null or v.sucursal_id = par.suc)
    union all
    select ap.fecha, ap.importe, 'entro' from apartado_pagos ap join apartados a on a.id = ap.apartado_id, par
     where ap.forma = 'efectivo' and ap.tipo in ('anticipo','abono') and (par.suc is null or a.sucursal_id = par.suc)
    union all
    select m.fecha, m.importe, 'entro' from saldo_favor_movimientos m, par
     where m.forma = 'efectivo' and m.importe > 0 and (par.suc is null or m.sucursal_id = par.suc)
    union all
    select d.fecha, d.importe, 'devuelto' from venta_devoluciones d join ventas v on v.id = d.venta_id, par
     where d.forma = 'efectivo' and v.estado = 'confirmada' and (par.suc is null or v.sucursal_id = par.suc)
    union all
    select ap.fecha, ap.importe, 'devuelto' from apartado_pagos ap join apartados a on a.id = ap.apartado_id, par
     where ap.forma = 'efectivo' and ap.tipo = 'devolucion' and (par.suc is null or a.sucursal_id = par.suc)
    union all
    select r.fecha, r.importe, case r.tipo when 'gasto' then 'gastado' when 'devolucion' then 'devuelto' else 'retirado' end
      from retiros_caja r, par
     where not r.cancelado and r.forma = 'efectivo' and r.tipo <> 'ingreso' and (par.suc is null or r.sucursal_id = par.suc)
  ),
  m2 as (select to_char((fecha at time zone 'America/Mexico_City')::date, 'YYYY-MM') mes, clase, importe from mov)
  select coalesce(jsonb_agg(jsonb_build_object('mes', meses.mes,
      'entro', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'entro'), 0),
      'devuelto', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'devuelto'), 0),
      'gastado', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'gastado'), 0),
      'retirado', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'retirado'), 0)) order by meses.mes), '[]')
    from meses;
$function$;

-- ---------- B) Costos ----------
create or replace function public.costos_productos(p_ids uuid[] default null)
returns table (producto_id uuid, costo_promedio numeric, ultimo_costo numeric) language sql stable security definer set search_path = public as $$
  select pr.id, pr.costo_promedio, pr.ultimo_costo from productos pr
   where (p_ids is null or pr.id = any(p_ids))
     and ((select tiene_permiso('ver_costos')) or (p_ids is not null and (select tiene_permiso('recibir_mercancia'))));
$$;
create or replace function public.costos_movimientos(p_producto uuid)
returns table (id bigint, costo_unitario numeric) language sql stable security definer set search_path = public as $$
  select m.id, m.costo_unitario from movimientos m where m.producto_id = p_producto and (select tiene_permiso('ver_costos'));
$$;
-- Costo por unidad base de un renglón de venta; null sin permiso
create or replace function public.costo_partida(p_partida uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select vp.costo_unitario_base from venta_partidas vp where vp.id = p_partida and (select tiene_permiso('ver_costos'));
$$;

create or replace function public.reporte_ventas(p jsonb)
 RETURNS TABLE(id uuid, serie text, folio bigint, fecha timestamp with time zone, cliente text, cliente_id uuid, sucursal text, almacen text, vendedor_id uuid, tipo text, con_abono boolean, estado text, estatus text, subtotal numeric, descuento numeric, iva numeric, ieps numeric, total numeric, pagado numeric, saldo numeric, costo numeric, orden_compra text, comentarios text, cerrada boolean, formas jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select v.id, v.serie, v.folio, v.fecha, coalesce(c.razon_social, c.nombre), v.cliente_id,
         s.codigo || ' - ' || s.nombre, a.nombre, v.vendedor_id, v.tipo, v.con_abono, v.estado,
         case when v.estado = 'cancelada' then 'cancelada' when v.saldo > 0 then 'activa' else 'pagada' end,
         v.subtotal + v.descuento, v.descuento, v.iva, v.ieps, v.total, v.pagado, v.saldo,
         (select sum(round(vp.cantidad_base * costo_partida(vp.id), 2)) from venta_partidas vp where vp.venta_id = v.id),
         v.orden_compra, v.comentarios, v.cerrada,
         coalesce((select jsonb_agg(jsonb_build_object('forma', pg.forma, 'importe', pg.importe) order by pg.fecha)
                     from venta_pagos pg where pg.venta_id = v.id and pg.importe > 0), '[]')
    from ventas_filtradas(p) v
    left join clientes c on c.id = v.cliente_id
    left join sucursales s on s.id = v.sucursal_id
    left join almacenes a on a.id = v.almacen_id
   order by v.fecha desc
   limit 20000;
$function$;

create or replace function public.reporte_ventas_partidas(p jsonb)
 RETURNS TABLE(venta_id uuid, fecha timestamp with time zone, estado text, producto_id uuid, sku text, producto text, formato text, m2_por_caja numeric, piezas_por_caja integer, categoria text, marca text, unidad_base text, cantidad_base numeric, total numeric, descuento numeric, costo numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select v.id, v.fecha, v.estado, pr.id, pr.sku, pr.nombre, pr.formato, pr.m2_por_caja, pr.piezas_por_caja,
         cat.nombre, ma.nombre, pr.unidad_base, vp.cantidad_base, vp.total, vp.descuento,
         round(vp.cantidad_base * costo_partida(vp.id), 2)
    from ventas_filtradas(p) v
    join venta_partidas vp on vp.venta_id = v.id
    join productos pr on pr.id = vp.producto_id
    left join categorias cat on cat.id = pr.categoria_id
    left join marcas ma on ma.id = pr.marca_id
   limit 100000;
$function$;

create or replace function public.tablero(p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with
  par as (
    select coalesce(nullif(p->>'desde','')::date, date_trunc('month', now() at time zone 'America/Mexico_City')::date) desde,
           coalesce(nullif(p->>'hasta','')::date, (now() at time zone 'America/Mexico_City')::date) hasta,
           nullif(p->>'sucursal_id','')::uuid suc,
           nullif(p->>'categoria_id','')::uuid cat,
           (date_trunc('month', now() at time zone 'America/Mexico_City') - interval '23 months')::date inicio24
  ),
  v as (   -- ventas confirmadas (todas las fechas) del alcance
    select v.*, (v.fecha at time zone 'America/Mexico_City')::date dia
      from ventas v, par where v.estado = 'confirmada' and (par.suc is null or v.sucursal_id = par.suc)
  ),
  vr as (select v.* from v, par where v.dia between par.desde and par.hasta),
  meses as (select to_char(m, 'YYYY-MM') mes from par, generate_series(par.inicio24, par.inicio24 + interval '23 months', interval '1 month') m),
  pagos as (
    select (pg.fecha at time zone 'America/Mexico_City')::date dia, pg.importe
      from venta_pagos pg join ventas v on v.id = pg.venta_id, par
     where v.estado = 'confirmada' and pg.forma <> 'saldo_favor' and (par.suc is null or v.sucursal_id = par.suc)
  ),
  devol as (
    select (d.fecha at time zone 'America/Mexico_City')::date dia, d.importe
      from venta_devoluciones d join ventas v on v.id = d.venta_id, par where v.estado = 'confirmada' and (par.suc is null or v.sucursal_id = par.suc)
  ),
  partidas as (
    select vp.total, vp.cantidad_base, pr.sku, pr.nombre, pr.formato, pr.m2_por_caja, pr.piezas_por_caja, pr.unidad_base, pr.categoria_id,
           coalesce(cat.nombre, 'Sin categoría') categoria,
           -- cantidad comparable: m² en pisos, unidad base en lo demás
           case when pr.m2_por_caja is not null and pr.piezas_por_caja > 0 then vp.cantidad_base * pr.m2_por_caja / pr.piezas_por_caja
                else vp.cantidad_base end medida
      from vr join venta_partidas vp on vp.venta_id = vr.id
      join productos pr on pr.id = vp.producto_id
      left join categorias cat on cat.id = pr.categoria_id
  ),
  prod as (
    select sku, nombre, formato, m2_por_caja, unidad_base, sum(total) total, sum(cantidad_base) cantidad_base,
           sum(case when m2_por_caja is not null and piezas_por_caja > 0 then cantidad_base * m2_por_caja / piezas_por_caja end) m2,
           sum(medida) medida
      from partidas, par where par.cat is null or partidas.categoria_id = par.cat
     group by sku, nombre, formato, m2_por_caja, unidad_base
  )
  select jsonb_build_object(
    'desde', (select desde from par), 'hasta', (select hasta from par),
    'ventas_mes', (select coalesce(jsonb_agg(jsonb_build_object('mes', m.mes,
        'total', coalesce((select sum(total) from v where to_char(v.dia, 'YYYY-MM') = m.mes), 0),
        'ventas', (select count(*) from v where to_char(v.dia, 'YYYY-MM') = m.mes)) order by m.mes), '[]') from meses m),
    'cobros_mes', (select coalesce(jsonb_agg(jsonb_build_object('mes', m.mes,
        'cobrado', coalesce((select sum(importe) from pagos where to_char(pagos.dia, 'YYYY-MM') = m.mes), 0),
        'devuelto', coalesce((select sum(importe) from devol where to_char(devol.dia, 'YYYY-MM') = m.mes), 0)) order by m.mes), '[]') from meses m),
    'periodo', jsonb_build_object(
        'ventas_total', (select coalesce(sum(total), 0) from vr),
        'num_ventas', (select count(*) from vr),
        'descuentos', (select coalesce(sum(descuento), 0) from vr),
        'cobrado', (select coalesce(sum(importe), 0) from pagos, par where pagos.dia between par.desde and par.hasta),
        'devoluciones', (select coalesce(sum(importe), 0) from devol, par where devol.dia between par.desde and par.hasta),
        'por_cerrar', (select count(*) from vr where saldo = 0 and not cerrada),
        'gastos', (select coalesce(sum(g.importe), 0) from retiros_caja g, par
                    where g.tipo = 'gasto' and not g.cancelado and (par.suc is null or g.sucursal_id = par.suc)
                      and (g.fecha at time zone 'America/Mexico_City')::date between par.desde and par.hasta)),
    'capital', jsonb_build_object(
        'cxc', (select coalesce(sum(saldo), 0) from v where saldo > 0),
        'cxc_vencida', (select coalesce(sum(saldo), 0) from v where saldo > 0 and tipo = 'credito'
                          and vencimiento < (now() at time zone 'America/Mexico_City')::date),
        'num_con_saldo', (select count(*) from v where saldo > 0),
        'inventario', (select coalesce(sum(greatest(e.cantidad, 0) * coalesce(nullif(pr.costo_promedio, 0), pr.ultimo_costo, 0)), 0)
                         from existencias e join costos_productos() pr on pr.producto_id = e.producto_id
                         join almacenes a on a.id = e.almacen_id, par
                        where par.suc is null or a.sucursal_id = par.suc),
        'saldo_favor', (select coalesce(sum(saldo_a_favor), 0) from clientes)),
    'categorias', (select coalesce(jsonb_agg(x order by x.total desc), '[]') from (
        select categoria, sum(total) total from partidas group by categoria) x),
    'productos', (select coalesce(jsonb_agg(x order by x.total desc), '[]') from (select * from prod order by total desc limit 10) x),
    'productos_cantidad', (select coalesce(jsonb_agg(x order by x.medida desc), '[]') from (select * from prod order by medida desc limit 10) x),
    'sucursales', (select coalesce(jsonb_agg(x order by x.total desc), '[]') from (
        select s.codigo || ' - ' || s.nombre sucursal, sum(vr.total) total, count(*) ventas
          from vr join sucursales s on s.id = vr.sucursal_id group by s.codigo, s.nombre) x),
    'vendedores', (select coalesce(jsonb_agg(x order by x.total desc), '[]') from (
        select vendedor_id, sum(total) total, count(*) ventas from vr group by vendedor_id) x)
  );
$function$;

create or replace function public.resumen_contable(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_desde date := coalesce(nullif(p->>'desde','')::date, date_trunc('month', now() at time zone 'America/Mexico_City')::date);
  v_hasta date := coalesce(nullif(p->>'hasta','')::date, (now() at time zone 'America/Mexico_City')::date);
  v_suc uuid := nullif(p->>'sucursal_id','')::uuid;
  d0 timestamptz; d1 timestamptz; hoy date := (now() at time zone 'America/Mexico_City')::date;
  costos boolean := tiene_permiso('ver_costos');
  s record; v_res jsonb := '[]';
  v_ven jsonb; v_cob jsonb; v_dev jsonb; v_gas jsonb; v_cor jsonb; v_cxc jsonb; v_apa jsonb; v_inv numeric; v_costo numeric; v_ret numeric;
begin
  perform exigir(v_hasta >= v_desde, 'La fecha final debe ser igual o posterior a la inicial');
  perform exigir(v_hasta - v_desde <= 400, 'El periodo máximo es de un año');
  d0 := v_desde::timestamp at time zone 'America/Mexico_City';
  d1 := (v_hasta + 1)::timestamp at time zone 'America/Mexico_City';

  for s in select su.id, su.codigo, su.nombre from sucursales su
            where (v_suc is null or su.id = v_suc) and ve_sucursal(su.id) order by su.codigo loop

    select jsonb_build_object(
        'num', count(*) filter (where estado = 'confirmada'),
        'canceladas', count(*) filter (where estado = 'cancelada'),
        'total_canceladas', coalesce(sum(total) filter (where estado = 'cancelada'), 0),
        'subtotal', coalesce(sum(subtotal) filter (where estado = 'confirmada'), 0),
        'descuento', coalesce(sum(descuento) filter (where estado = 'confirmada'), 0),
        'iva', coalesce(sum(iva) filter (where estado = 'confirmada'), 0),
        'ieps', coalesce(sum(ieps) filter (where estado = 'confirmada'), 0),
        'total', coalesce(sum(total) filter (where estado = 'confirmada'), 0),
        'contado', coalesce(sum(total) filter (where estado = 'confirmada' and tipo = 'contado'), 0),
        'credito', coalesce(sum(total) filter (where estado = 'confirmada' and tipo = 'credito'), 0),
        'con_iva', count(*) filter (where estado = 'confirmada' and iva > 0),
        'publico_general', coalesce(sum(v.total) filter (where estado = 'confirmada' and c.es_publico_general), 0),
        'clientes_registrados', coalesce(sum(v.total) filter (where estado = 'confirmada' and not c.es_publico_general), 0))
      into v_ven
      from ventas v join clientes c on c.id = v.cliente_id
     where v.sucursal_id = s.id and v.fecha >= d0 and v.fecha < d1;

    v_costo := null;
    if costos then
      -- sin lo devuelto: (cantidad − devuelta) en unidad base × costo
      select coalesce(sum(round((vp.cantidad - vp.cantidad_devuelta) * vp.factor * costo_partida(vp.id), 2)), 0) into v_costo
        from venta_partidas vp join ventas v on v.id = vp.venta_id
       where v.sucursal_id = s.id and v.estado = 'confirmada' and v.fecha >= d0 and v.fecha < d1;
    end if;

    -- Dinero que entró en el periodo, por forma (ventas, apartados y abonos a saldo a favor)
    with e as (
      select pg.forma, pg.importe from venta_pagos pg join ventas v on v.id = pg.venta_id
       where v.sucursal_id = s.id and v.estado = 'confirmada' and pg.forma not in ('saldo_favor','anticipo') and pg.fecha >= d0 and pg.fecha < d1
      union all
      select ap.forma, ap.importe from apartado_pagos ap join apartados a on a.id = ap.apartado_id
       where a.sucursal_id = s.id and ap.tipo in ('anticipo','abono') and ap.fecha >= d0 and ap.fecha < d1
      union all
      select m.forma, m.importe from saldo_favor_movimientos m
       where m.sucursal_id = s.id and m.forma is not null and m.importe > 0 and m.fecha >= d0 and m.fecha < d1)
    select coalesce(jsonb_object_agg(forma, total), '{}') into v_cob from (select forma, sum(importe) total from e group by forma) x;

    -- Devoluciones: dinero regresado por forma y lo que quedó como saldo a favor
    with d as (
      select dv.forma, dv.importe from venta_devoluciones dv join ventas v on v.id = dv.venta_id
       where v.sucursal_id = s.id and v.estado = 'confirmada' and dv.fecha >= d0 and dv.fecha < d1
      union all
      select ap.forma, ap.importe from apartado_pagos ap join apartados a on a.id = ap.apartado_id
       where a.sucursal_id = s.id and ap.tipo = 'devolucion' and ap.fecha >= d0 and ap.fecha < d1
      union all
      select r.forma, r.importe from retiros_caja r
       where r.sucursal_id = s.id and r.tipo = 'devolucion' and not r.cancelado and r.fecha >= d0 and r.fecha < d1)
    select jsonb_build_object(
      'dinero', (select coalesce(jsonb_object_agg(forma, total), '{}') from (select forma, sum(importe) total from d group by forma) x),
      'saldo_favor', (select coalesce(sum(dp.importe), 0) from devoluciones_producto dp join ventas v on v.id = dp.venta_id
                       where v.sucursal_id = s.id and dp.destino = 'saldo_favor' and dp.fecha >= d0 and dp.fecha < d1),
      'sin_venta', (select coalesce(sum(r.importe), 0) from retiros_caja r
                     where r.sucursal_id = s.id and r.tipo = 'devolucion' and not r.cancelado and r.fecha >= d0 and r.fecha < d1),
      'productos', (select coalesce(sum(dp.importe), 0) from devoluciones_producto dp join ventas v on v.id = dp.venta_id
                     where v.sucursal_id = s.id and dp.fecha >= d0 and dp.fecha < d1))
      into v_dev;

    select jsonb_build_object(
      'total', coalesce(sum(importe), 0),
      'con_factura', coalesce(sum(importe) filter (where con_factura), 0),
      'categorias', coalesce((select jsonb_agg(jsonb_build_object('categoria', categoria, 'importe', imp) order by imp desc)
                                from (select coalesce(categoria, 'Sin categoría') categoria, sum(importe) imp from retiros_caja
                                       where sucursal_id = s.id and tipo = 'gasto' and not cancelado and fecha >= d0 and fecha < d1
                                       group by 1) g), '[]'),
      'por_forma', coalesce((select jsonb_object_agg(forma, imp) from (select forma, sum(importe) imp from retiros_caja
                                where sucursal_id = s.id and tipo = 'gasto' and not cancelado and fecha >= d0 and fecha < d1 group by forma) f), '{}'))
      into v_gas
      from retiros_caja where sucursal_id = s.id and tipo = 'gasto' and not cancelado and fecha >= d0 and fecha < d1;

    select coalesce(sum(importe), 0) into v_ret from retiros_caja
     where sucursal_id = s.id and tipo = 'retiro' and not cancelado and fecha >= d0 and fecha < d1;

    select jsonb_build_object('num', count(*), 'total', coalesce(sum(total_general), 0), 'diferencia', coalesce(sum(diferencia), 0),
                              'con_diferencia', count(*) filter (where diferencia <> 0))
      into v_cor from cortes_caja where sucursal_id = s.id and hasta >= d0 and hasta < d1;

    -- Al día de hoy
    select jsonb_build_object('saldo', coalesce(sum(saldo), 0), 'vencido', coalesce(sum(saldo) filter (where vencimiento < hoy), 0),
                              'notas', count(*))
      into v_cxc from ventas where sucursal_id = s.id and estado = 'confirmada' and saldo > 0;
    select jsonb_build_object('num', count(*), 'total', coalesce(sum(total), 0), 'saldo', coalesce(sum(saldo), 0))
      into v_apa from apartados where sucursal_id = s.id and estado = 'abierto';
    v_inv := null;
    if costos then
      select coalesce(sum(round(greatest(e.cantidad, 0) * coalesce(cp.costo_promedio, 0), 2)), 0) into v_inv
        from existencias e join almacenes al on al.id = e.almacen_id join productos pr on pr.id = e.producto_id
             join costos_productos() cp on cp.producto_id = e.producto_id
       where al.sucursal_id = s.id and pr.tipo = 'producto';
    end if;

    v_res := v_res || jsonb_build_object('sucursal_id', s.id, 'codigo', s.codigo, 'nombre', s.nombre,
      'ventas', v_ven, 'ventas_netas', (v_ven->>'subtotal')::numeric - (v_dev->>'productos')::numeric,
      'costo', v_costo, 'utilidad', case when v_costo is null then null else (v_ven->>'subtotal')::numeric - (v_dev->>'productos')::numeric - v_costo end,
      'cobranza', v_cob, 'devoluciones', v_dev, 'gastos', v_gas, 'retiros', v_ret, 'cortes', v_cor,
      'por_cobrar', v_cxc, 'apartados', v_apa, 'inventario', v_inv);
  end loop;

  return jsonb_build_object('desde', v_desde, 'hasta', v_hasta, 'costos', costos, 'sucursales', v_res);
end $function$;

create or replace function public.existencias_consulta(p jsonb)
 RETURNS TABLE(producto_id uuid, sku text, nombre text, formato text, presentacion text, unidad_base text, piezas_por_caja integer, m2_por_caja numeric, marca text, categoria text, activo boolean, costo numeric, total numeric, apartado numeric, por_almacen jsonb, total_filas bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with par as (
    select nullif(trim(p->>'texto'), '') texto, nullif(p->>'marca_id','')::uuid marca, nullif(p->>'categoria_id','')::uuid cat,
           nullif(p->>'almacen_id','')::uuid alm, coalesce(p->>'filtro', '') filtro, coalesce((p->>'inactivos')::boolean, false) inactivos,
           least(coalesce(nullif(p->>'limite','')::int, 50), 5000) lim, coalesce(nullif(p->>'desplazamiento','')::int, 0) desp,
           coalesce(nullif(p->>'orden',''), 'marca') orden
  ),
  base as (
    select pr.id, pr.sku, pr.nombre, pr.formato, pr.presentacion, pr.unidad_base, pr.piezas_por_caja, pr.m2_por_caja,
           ma.nombre marca, cat.nombre categoria, pr.activo, pr.creado_en,
           coalesce(nullif(cp.costo_promedio, 0), cp.ultimo_costo, 0) costo,
           coalesce((select sum(e.cantidad) from existencias e, par where e.producto_id = pr.id and (par.alm is null or e.almacen_id = par.alm)), 0) total,
           coalesce((select sum(e.apartado) from existencias e, par where e.producto_id = pr.id and (par.alm is null or e.almacen_id = par.alm)), 0) apartado,
           coalesce((select jsonb_agg(jsonb_build_object('almacen_id', e.almacen_id, 'cantidad', e.cantidad, 'apartado', e.apartado))
                       from existencias e where e.producto_id = pr.id and (e.cantidad <> 0 or e.apartado <> 0)), '[]') por_almacen
      from productos pr
      left join costos_productos() cp on cp.producto_id = pr.id
      left join marcas ma on ma.id = pr.marca_id
      left join categorias cat on cat.id = pr.categoria_id, par
     where pr.tipo = 'producto'
       and (par.inactivos or pr.activo)
       and (par.texto is null or pr.sku ilike '%' || par.texto || '%' or pr.nombre ilike '%' || par.texto || '%'
            or pr.formato ilike '%' || par.texto || '%' or pr.codigo_barras = par.texto)
       and (par.marca is null or pr.marca_id = par.marca)
       and (par.cat is null or pr.categoria_id = par.cat)
  ),
  filtrada as (
    select b.* from base b, par
     where case par.filtro when 'con' then b.total > 0 when 'sin' then b.total = 0 when 'negativa' then b.total < 0 else true end
  )
  select f.id, f.sku, f.nombre, f.formato, f.presentacion, f.unidad_base, f.piezas_por_caja, f.m2_por_caja, f.marca, f.categoria,
         f.activo, f.costo, f.total, f.apartado, f.por_almacen, count(*) over ()
    from filtrada f, par
   order by
     case when par.orden = 'reciente' then f.creado_en end desc nulls last,
     case when par.orden = 'antiguo'  then f.creado_en end asc nulls last,
     case when par.orden = 'mayor'    then f.total end desc nulls last,
     case when par.orden = 'menor'    then f.total end asc nulls last,
     f.marca nulls last, f.formato nulls last, f.nombre, f.id
   limit (select lim from par) offset (select desp from par);
$function$;

do $$
declare t record; v_cols text;
begin
  for t in select * from (values ('productos', array['costo_promedio','ultimo_costo']), ('movimientos', array['costo_unitario']),
                                 ('venta_partidas', array['costo_unitario_base'])) x(tabla, ocultas) loop
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols from information_schema.columns
     where table_schema = 'public' and table_name = t.tabla and column_name <> all (t.ocultas);
    execute format('revoke select on public.%I from authenticated, anon', t.tabla);
    execute format('grant select (%s) on public.%I to authenticated', v_cols, t.tabla);
  end loop;
end $$;

drop policy if exists entradas_sel on public.entradas;
create policy entradas_sel on public.entradas for select to authenticated
  using (ve_sucursal(sucursal_id) and (tiene_permiso('ver_costos') or tiene_permiso('recibir_mercancia')));
-- entrada_partidas ya depende de entradas (su política consulta esa tabla)

revoke execute on function public.pagos_cortados(uuid), public.cancelar_venta(uuid, text, boolean), public.costos_productos(uuid[]),
  public.costos_movimientos(uuid), public.costo_partida(uuid) from public, anon;
grant execute on function public.pagos_cortados(uuid), public.cancelar_venta(uuid, text, boolean), public.costos_productos(uuid[]),
  public.costos_movimientos(uuid), public.costo_partida(uuid) to authenticated;

commit;
