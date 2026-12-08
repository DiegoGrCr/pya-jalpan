-- =============================================================================
-- Devoluciones de dinero sin venta en el sistema (desde el corte de caja)
--  * Para notas que no existen aquí (p. ej. vendidas en el sistema anterior) o productos sin registrar:
--    se anota el importe, la forma en que se devolvió, el folio de la nota original, qué se devolvió y,
--    opcional, el cliente. No mueve inventario.
--  * Se guarda en retiros_caja con tipo 'devolucion'; sale en el corte como «Devoluciones sin venta»
--    (descuenta del efectivo esperado si fue en efectivo), en el resumen contable y en la actividad.
--  * Permiso devolucion_sin_venta: administrador y gerente (se puede dar a otros usuarios).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.retiros_caja drop constraint if exists retiros_caja_tipo_check;
alter table public.retiros_caja add constraint retiros_caja_tipo_check check (tipo in ('retiro', 'gasto', 'devolucion'));
alter table public.retiros_caja add column if not exists referencia text;
alter table public.retiros_caja add column if not exists cliente text;

insert into public.permisos (clave, descripcion) values ('devolucion_sin_venta', 'Registrar en el corte devoluciones de dinero de notas que no están en el sistema')
on conflict do nothing;
insert into public.rol_permisos (rol, permiso) values ('administrador', 'devolucion_sin_venta'), ('gerente', 'devolucion_sin_venta')
on conflict do nothing;

create or replace function public.registrar_retiro(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_fecha timestamptz := least(coalesce(nullif(p->>'fecha','')::timestamptz, now()), now()); v_imp numeric := round(nullif(p->>'importe','')::numeric, 2);
        v_tipo text := coalesce(nullif(p->>'tipo',''), 'retiro'); v_forma text := coalesce(nullif(p->>'forma',''), 'efectivo');
        v_dev boolean := coalesce(p->>'tipo','') = 'devolucion';
begin
  perform exigir(length(coalesce(p->>'idempotency_key','')) >= 8, 'Falta la clave de idempotencia');
  select id into v_id from retiros_caja where idempotency_key = p->>'idempotency_key';
  if v_id is not null then return jsonb_build_object('retiro_id', v_id, 'repetida', true); end if;
  perform exigir(opera_sucursal((p->>'sucursal_id')::uuid), 'No puedes registrar movimientos de caja en esta sucursal');
  perform exigir(v_tipo in ('retiro', 'gasto', 'devolucion'), 'Tipo no válido');
  perform exigir(not v_dev or tiene_permiso('devolucion_sin_venta'), 'No tienes permiso para registrar devoluciones sin venta; pídesela a un gerente o administrador');
  perform exigir(not v_dev or length(trim(coalesce(p->>'referencia',''))) > 0, 'Escribe el folio de la nota o ticket original');
  perform exigir(v_imp is not null and v_imp > 0, 'El importe debe ser mayor a cero');
  perform exigir(length(trim(coalesce(p->>'concepto',''))) > 0, 'Indica el concepto');
  perform exigir(v_tipo <> 'retiro' or v_forma = 'efectivo', 'Un retiro siempre es de efectivo');
  perform exigir(v_tipo <> 'gasto' or length(trim(coalesce(p->>'categoria',''))) > 0, 'Elige la categoría del gasto');
  perform exigir(v_fecha > coalesce((select max(hasta) from cortes_caja where sucursal_id = (p->>'sucursal_id')::uuid), '-infinity'),
                'Esa fecha ya está en un corte cerrado');
  insert into retiros_caja (sucursal_id, importe, concepto, usuario_id, idempotency_key, tipo, categoria, forma, proveedor, fecha, con_factura, factura_folio,
                            referencia, cliente)
  values ((p->>'sucursal_id')::uuid, v_imp, trim(p->>'concepto'), auth.uid(), p->>'idempotency_key', v_tipo,
          nullif(trim(p->>'categoria'), ''), v_forma, nullif(trim(p->>'proveedor'), ''),
          -- un gasto se puede anotar con la fecha en que se pagó (no futura, dentro del corte abierto)
          v_fecha,
          v_tipo = 'gasto' and coalesce((p->>'con_factura')::boolean, false),
          case when v_tipo = 'gasto' and coalesce((p->>'con_factura')::boolean, false) then nullif(upper(trim(p->>'factura_folio')), '') end,
          case when v_dev then upper(trim(p->>'referencia')) end, case when v_dev then nullif(trim(p->>'cliente'), '') end)
  returning id into v_id;
  perform registrar_bitacora(v_tipo, 'retiros_caja', v_id::text, null, p);
  return jsonb_build_object('retiro_id', v_id, 'repetida', false);
end $$;

create or replace function public.corte_resumen(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_suc uuid := (p->>'sucursal_id')::uuid; v_desde timestamptz; v_hasta timestamptz := now(); v_ultimo timestamptz; v_lim timestamptz; v_ent jsonb; v_sal jsonb; v_ret jsonb;
        v_total numeric; v_efectivo numeric; v_gas jsonb; v_ven jsonb; v_dsv jsonb;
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
    select 'Devoluciones de ventas' concepto, d.forma, d.importe
      from venta_devoluciones d join ventas v on v.id = d.venta_id
     where v.sucursal_id = v_suc and d.fecha > v_desde and d.fecha <= v_hasta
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
                  'usuario', (select nombre from perfiles where user_id = r.usuario_id)) order by r.fecha), '[]')
    into v_ret from retiros_caja r where r.sucursal_id = v_suc and r.corte_id is null and not r.cancelado and r.tipo = 'retiro'
                                and r.fecha > v_lim and r.fecha <= v_hasta;

  -- Gastos del corte (cualquier forma de pago; los de efectivo salen de la caja)
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'fecha', g.fecha, 'importe', g.importe, 'concepto', g.concepto, 'categoria', g.categoria,
                  'forma', g.forma, 'proveedor', g.proveedor, 'usuario', (select nombre from perfiles where user_id = g.usuario_id)) order by g.fecha), '[]')
    into v_gas from retiros_caja g where g.sucursal_id = v_suc and g.corte_id is null and not g.cancelado and g.tipo = 'gasto'
                                and g.fecha > v_lim and g.fecha <= v_hasta;

  v_ven := corte_ventas_periodo(v_suc, v_desde, v_hasta);

  v_total := coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ent) x), 0)
           - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_sal) x), 0);
  v_efectivo := coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ent) x where x->>'forma' = 'efectivo'), 0)
              - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_sal) x where x->>'forma' = 'efectivo'), 0)
              - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ret) x), 0)
              - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x where x->>'forma' = 'efectivo'), 0);

  return jsonb_build_object('sucursal_id', v_suc, 'desde', v_desde, 'hasta', v_hasta, 'ultimo_corte', v_ultimo, 'entradas', v_ent, 'salidas', v_sal, 'retiros', v_ret,
    'retirado', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_ret) x), 0),
    'gastos', v_gas, 'ventas', v_ven, 'devoluciones_sin_venta', v_dsv,
    'gastado', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x), 0),
    'gastado_efectivo', coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x where x->>'forma' = 'efectivo'), 0),
    'neto', v_total - coalesce((select sum((x->>'importe')::numeric) from jsonb_array_elements(v_gas) x), 0),
    'total_general', v_total, 'efectivo_esperado', v_efectivo,
    'por_forma', (select coalesce(jsonb_object_agg(forma, total), '{}') from (
        select forma, sum(case when signo then importe else -importe end) total from (
          select (x->>'forma') forma, (x->>'importe')::numeric importe, true signo from jsonb_array_elements(v_ent) x
          union all select (x->>'forma'), (x->>'importe')::numeric, false from jsonb_array_elements(v_sal) x) z group by forma) y));
end $$;

create or replace function public.cerrar_corte(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_suc uuid := (p->>'sucursal_id')::uuid; v_res jsonb; v_id uuid; v_serie text; v_folio bigint; v_contado numeric := round(nullif(p->>'efectivo_contado','')::numeric, 2);
begin
  perform exigir(length(coalesce(p->>'idempotency_key','')) >= 8, 'Falta la clave de idempotencia');
  perform pg_advisory_xact_lock(hashtextextended('corte:' || v_suc::text, 0));
  select id into v_id from cortes_caja where idempotency_key = p->>'idempotency_key';
  if v_id is not null then return jsonb_build_object('corte_id', v_id, 'repetida', true); end if;
  perform exigir(v_contado is not null and v_contado >= 0, 'Escribe el efectivo contado');
  v_res := corte_resumen(jsonb_build_object('sucursal_id', v_suc, 'desde', p->>'desde', 'hasta', p->>'hasta'));
  -- Si la sucursal no tiene serie de cortes, se crea (código de sucursal + X)
  insert into series (sucursal_id, tipo_documento, prefijo)
  select v_suc, 'corte', su.codigo || 'X' from sucursales su
   where su.id = v_suc and not exists (select 1 from series where sucursal_id = v_suc and tipo_documento = 'corte' and activa)
  on conflict do nothing;
  select s.serie, s.folio into v_serie, v_folio from siguiente_folio(v_suc, 'corte') s;
  insert into cortes_caja (sucursal_id, serie, folio, desde, hasta, resumen, total_general, efectivo_esperado, efectivo_contado, diferencia, notas, usuario_id, idempotency_key)
  values (v_suc, v_serie, v_folio, (v_res->>'desde')::timestamptz, (v_res->>'hasta')::timestamptz, v_res, (v_res->>'total_general')::numeric,
          (v_res->>'efectivo_esperado')::numeric, v_contado, v_contado - (v_res->>'efectivo_esperado')::numeric,
          nullif(trim(p->>'notas'), ''), auth.uid(), p->>'idempotency_key')
  returning id into v_id;
  -- solo los retiros, gastos y devoluciones sin venta que entraron en este corte (los posteriores quedan para el siguiente)
  update retiros_caja set corte_id = v_id
   where id in (select (x->>'id')::uuid from jsonb_array_elements(v_res->'retiros') x
                union all select (x->>'id')::uuid from jsonb_array_elements(v_res->'gastos') x
                union all select (x->>'id')::uuid from jsonb_array_elements(coalesce(v_res->'devoluciones_sin_venta', '[]')) x);
  perform registrar_bitacora('corte', 'cortes_caja', v_id::text, null, jsonb_build_object('total', v_res->>'total_general', 'contado', v_contado));
  return jsonb_build_object('corte_id', v_id, 'serie', v_serie, 'folio', v_folio, 'repetida', false);
end $$;

create or replace function public.resumen_contable(p jsonb)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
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
      select coalesce(sum(round((vp.cantidad - vp.cantidad_devuelta) * vp.factor * vp.costo_unitario_base, 2)), 0) into v_costo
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
       where v.sucursal_id = s.id and dv.fecha >= d0 and dv.fecha < d1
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
      select coalesce(sum(round(greatest(e.cantidad, 0) * coalesce(pr.costo_promedio, 0), 2)), 0) into v_inv
        from existencias e join almacenes al on al.id = e.almacen_id join productos pr on pr.id = e.producto_id
       where al.sucursal_id = s.id and pr.tipo = 'producto';
    end if;

    v_res := v_res || jsonb_build_object('sucursal_id', s.id, 'codigo', s.codigo, 'nombre', s.nombre,
      'ventas', v_ven, 'ventas_netas', (v_ven->>'subtotal')::numeric - (v_dev->>'productos')::numeric,
      'costo', v_costo, 'utilidad', case when v_costo is null then null else (v_ven->>'subtotal')::numeric - (v_dev->>'productos')::numeric - v_costo end,
      'cobranza', v_cob, 'devoluciones', v_dev, 'gastos', v_gas, 'retiros', v_ret, 'cortes', v_cor,
      'por_cobrar', v_cxc, 'apartados', v_apa, 'inventario', v_inv);
  end loop;

  return jsonb_build_object('desde', v_desde, 'hasta', v_hasta, 'costos', costos, 'sucursales', v_res);
end $$;

create or replace function public.actividad_reciente(p jsonb)
returns table (fecha timestamptz, tipo text, sucursal_id uuid, sucursal text, usuario text, texto text, importe numeric, enlace text)
language sql stable security definer set search_path = public as $$
  with par as (select nullif(p->>'sucursal_id','')::uuid suc, coalesce(nullif(p->>'antes','')::timestamptz, now() + interval '1 minute') antes,
                      least(coalesce(nullif(p->>'limite','')::int, 100), 300) lim),
  ev as (
    select v.fecha, 'venta' tipo, v.sucursal_id, v.vendedor_id uid,
           format('Venta %s %s · %s', v.serie, v.folio, coalesce(c.razon_social, c.nombre)) texto, v.total importe, '/ventas/' || v.id enlace
      from ventas v join clientes c on c.id = v.cliente_id
    union all
    select v.cancelada_en, 'cancelacion', v.sucursal_id, v.cancelada_por, format('Canceló la venta %s %s', v.serie, v.folio), v.total, '/ventas/' || v.id
      from ventas v where v.cancelada_en is not null
    union all
    select pg.fecha, 'abono', v.sucursal_id, pg.usuario_id, format('Abono a %s %s · %s', v.serie, v.folio, coalesce(c.razon_social, c.nombre)), pg.importe, '/ventas/' || v.id
      from venta_pagos pg join ventas v on v.id = pg.venta_id join clientes c on c.id = v.cliente_id where pg.usuario_id is not null
    union all
    select d.fecha, 'devolucion', v.sucursal_id, d.usuario_id, format('Devolución de la venta %s %s · %s', v.serie, v.folio, d.motivo), d.importe, '/ventas/' || v.id
      from devoluciones_producto d join ventas v on v.id = d.venta_id
    union all
    select e.fecha, 'recepcion', e.sucursal_id, e.usuario_id, format('Recepción %s %s · %s', e.serie, e.folio, coalesce(pv.nombre, 'sin proveedor')), e.total, '/inventarios/recepcion/' || e.id
      from entradas e left join proveedores pv on pv.id = e.proveedor_id
    union all
    select t.enviado_en, 'traspaso', t.sucursal_id, t.enviado_por, format('Envió el traspaso %s %s a %s', t.serie, t.folio, ad.nombre), null::numeric, '/inventarios/traspasos'
      from traspasos t join almacenes ad on ad.id = t.almacen_destino
    union all
    select t.recibido_en, 'traspaso', ad.sucursal_id, t.recibido_por, format('Recibió el traspaso %s %s de %s', t.serie, t.folio, ao.nombre), null, '/inventarios/traspasos'
      from traspasos t join almacenes ad on ad.id = t.almacen_destino join almacenes ao on ao.id = t.almacen_origen where t.recibido_en is not null
    union all
    select a.fecha, 'ajuste', a.sucursal_id, a.usuario_id, format('%s %s %s · %s', case a.origen when 'conteo' then 'Conteo físico' else 'Ajuste de inventario' end, a.serie, a.folio, a.motivo), null, '/inventarios/ajustes'
      from ajustes a
    union all
    select r.fecha, r.tipo, r.sucursal_id, r.usuario_id,
           case when r.tipo = 'gasto' then format('Gasto · %s · %s', coalesce(r.categoria, 'Sin categoría'), r.concepto)
                when r.tipo = 'devolucion' then format('Devolución sin venta · nota %s · %s', r.referencia, r.concepto)
                else format('Retiro de caja · %s', r.concepto) end,
           r.importe, case when r.tipo = 'gasto' then '/finanzas/gastos' else '/finanzas/corte' end
      from retiros_caja r where not r.cancelado
    union all
    select k.hasta, 'corte', k.sucursal_id, k.usuario_id,
           format('Corte de caja %s %s%s', k.serie, k.folio, case when k.diferencia <> 0 then format(' · diferencia %s', to_char(k.diferencia, 'FM$999,999,990.00')) else '' end),
           k.total_general, '/finanzas/corte'
      from cortes_caja k
    union all
    select ap.fecha, 'apartado', ap.sucursal_id, ap.vendedor_id, format('Apartado %s %s · %s', ap.serie, ap.folio, coalesce(c.razon_social, c.nombre)), ap.total, '/ventas/apartados/' || ap.id
      from apartados ap join clientes c on c.id = ap.cliente_id
    union all
    select en.entregado_en, 'envio', en.sucursal_id, en.entregado_por, format('Entregó el envío #%s a %s', en.numero, en.destino), null, '/agenda'
      from envios en where en.estado = 'entregado' and en.entregado_en is not null
  )
  select ev.fecha, ev.tipo, ev.sucursal_id, coalesce(s.codigo || ' - ' || s.nombre, ''), coalesce(pf.nombre, ''), ev.texto, ev.importe, ev.enlace
    from ev
    cross join par
    left join sucursales s on s.id = ev.sucursal_id
    left join perfiles pf on pf.user_id = ev.uid
   where ev.fecha < par.antes and ev.fecha > now() - interval '90 days'
     and (par.suc is null or ev.sucursal_id = par.suc)
     and exists (select 1 from perfiles yo where yo.user_id = auth.uid() and yo.activo)
   order by 1 desc
   limit (select lim from par);
$$;

commit;
