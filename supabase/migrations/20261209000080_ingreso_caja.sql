-- =============================================================================
-- Ingreso de efectivo a la caja (p. ej. cuando a la sucursal le traen cambio: monedas y billetes chicos)
--  * Se guarda en retiros_caja con tipo 'ingreso', siempre en efectivo; «recibi_de» = quién lo trajo (opcional).
--  * En el corte suma al efectivo esperado; no es venta ni cobro, así que no entra al total general.
--  * El histórico de efectivo del tablero no lo cuenta (igual que los retiros, es dinero del propio negocio).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.retiros_caja drop constraint if exists retiros_caja_tipo_check;
alter table public.retiros_caja add constraint retiros_caja_tipo_check check (tipo in ('retiro', 'gasto', 'devolucion', 'ingreso'));

create or replace function public.registrar_retiro(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_fecha timestamptz := least(coalesce(nullif(p->>'fecha','')::timestamptz, now()), now()); v_imp numeric := round(nullif(p->>'importe','')::numeric, 2);
        v_tipo text := coalesce(nullif(p->>'tipo',''), 'retiro'); v_forma text := coalesce(nullif(p->>'forma',''), 'efectivo');
        v_dev boolean := coalesce(p->>'tipo','') = 'devolucion'; v_serie text; v_folio bigint;
begin
  perform exigir(length(coalesce(p->>'idempotency_key','')) >= 8, 'Falta la clave de idempotencia');
  select id into v_id from retiros_caja where idempotency_key = p->>'idempotency_key';
  if v_id is not null then return jsonb_build_object('retiro_id', v_id, 'repetida', true); end if;
  perform exigir(opera_sucursal((p->>'sucursal_id')::uuid), 'No puedes registrar movimientos de caja en esta sucursal');
  perform exigir(v_tipo in ('retiro', 'gasto', 'devolucion', 'ingreso'), 'Tipo no válido');
  perform exigir(v_tipo <> 'ingreso' or v_forma = 'efectivo', 'Un ingreso a caja siempre es de efectivo');
  perform exigir(not v_dev or tiene_permiso('devolucion_sin_venta'), 'No tienes permiso para registrar devoluciones sin venta; pídesela a un gerente o administrador');
  perform exigir(not v_dev or length(trim(coalesce(p->>'referencia',''))) > 0, 'Escribe el folio de la nota o ticket original');
  perform exigir(v_imp is not null and v_imp > 0, 'El importe debe ser mayor a cero');
  perform exigir(length(trim(coalesce(p->>'concepto',''))) > 0, 'Indica el concepto');
  perform exigir(v_tipo <> 'retiro' or v_forma = 'efectivo', 'Un retiro siempre es de efectivo');
  perform exigir(v_tipo <> 'gasto' or length(trim(coalesce(p->>'categoria',''))) > 0, 'Elige la categoría del gasto');
  perform exigir(v_tipo <> 'retiro' or length(trim(coalesce(p->>'recibi_de',''))) > 0, 'Escribe de quién se recibe el dinero (Recibí de)');
  perform exigir(v_fecha > coalesce((select max(hasta) from cortes_caja where sucursal_id = (p->>'sucursal_id')::uuid), '-infinity'),
                'Esa fecha ya está en un corte cerrado');
  -- Folio consecutivo del recibo de retiro por sucursal (código de sucursal + R); la serie se crea sola
  if v_tipo = 'retiro' then
    insert into series (sucursal_id, tipo_documento, prefijo)
    select su.id, 'retiro', su.codigo || 'R' from sucursales su
     where su.id = (p->>'sucursal_id')::uuid
       and not exists (select 1 from series where sucursal_id = su.id and tipo_documento = 'retiro' and activa)
    on conflict do nothing;
    select s.serie, s.folio into v_serie, v_folio from siguiente_folio((p->>'sucursal_id')::uuid, 'retiro') s;
  end if;
  insert into retiros_caja (sucursal_id, importe, concepto, usuario_id, idempotency_key, tipo, categoria, forma, proveedor, fecha, con_factura, factura_folio,
                            referencia, cliente, serie, folio, recibi_de, dado_a)
  values ((p->>'sucursal_id')::uuid, v_imp, trim(p->>'concepto'), auth.uid(), p->>'idempotency_key', v_tipo,
          nullif(trim(p->>'categoria'), ''), v_forma, nullif(trim(p->>'proveedor'), ''),
          -- un gasto se puede anotar con la fecha en que se pagó (no futura, dentro del corte abierto)
          v_fecha,
          v_tipo = 'gasto' and coalesce((p->>'con_factura')::boolean, false),
          case when v_tipo = 'gasto' and coalesce((p->>'con_factura')::boolean, false) then nullif(upper(trim(p->>'factura_folio')), '') end,
          case when v_dev then upper(trim(p->>'referencia')) end, case when v_dev then nullif(trim(p->>'cliente'), '') end,
          v_serie, v_folio,
          case when v_tipo = 'retiro' then trim(p->>'recibi_de') when v_tipo = 'ingreso' then nullif(trim(p->>'recibi_de'), '') end, case when v_tipo = 'retiro' then nullif(trim(p->>'dado_a'), '') end)
  returning id into v_id;
  perform registrar_bitacora(v_tipo, 'retiros_caja', v_id::text, null, p);
  return jsonb_build_object('retiro_id', v_id, 'serie', v_serie, 'folio', v_folio, 'repetida', false);
end $$;

create or replace function public.corte_resumen(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
  v_res := corte_resumen(jsonb_build_object('sucursal_id', v_suc, 'desde', p->>'desde', 'hasta', p->>'hasta', 'efectivo_inicial', p->>'efectivo_inicial'));
  -- Si la sucursal no tiene serie de cortes, se crea (código de sucursal + X)
  insert into series (sucursal_id, tipo_documento, prefijo)
  select v_suc, 'corte', su.codigo || 'X' from sucursales su
   where su.id = v_suc and not exists (select 1 from series where sucursal_id = v_suc and tipo_documento = 'corte' and activa)
  on conflict do nothing;
  select s.serie, s.folio into v_serie, v_folio from siguiente_folio(v_suc, 'corte') s;
  insert into cortes_caja (sucursal_id, serie, folio, desde, hasta, resumen, total_general, efectivo_esperado, efectivo_contado, diferencia, notas, usuario_id, idempotency_key, efectivo_inicial)
  values (v_suc, v_serie, v_folio, (v_res->>'desde')::timestamptz, (v_res->>'hasta')::timestamptz, v_res, (v_res->>'total_general')::numeric,
          (v_res->>'efectivo_esperado')::numeric, v_contado, v_contado - (v_res->>'efectivo_esperado')::numeric,
          nullif(trim(p->>'notas'), ''), auth.uid(), p->>'idempotency_key', (v_res->>'efectivo_inicial')::numeric)
  returning id into v_id;
  -- solo los retiros, gastos, devoluciones sin venta e ingresos que entraron en este corte (los posteriores quedan para el siguiente)
  update retiros_caja set corte_id = v_id
   where id in (select (x->>'id')::uuid from jsonb_array_elements(v_res->'retiros') x
                union all select (x->>'id')::uuid from jsonb_array_elements(v_res->'gastos') x
                union all select (x->>'id')::uuid from jsonb_array_elements(coalesce(v_res->'devoluciones_sin_venta', '[]')) x
                union all select (x->>'id')::uuid from jsonb_array_elements(coalesce(v_res->'ingresos', '[]')) x);
  perform registrar_bitacora('corte', 'cortes_caja', v_id::text, null, jsonb_build_object('total', v_res->>'total_general', 'contado', v_contado));
  return jsonb_build_object('corte_id', v_id, 'serie', v_serie, 'folio', v_folio, 'repetida', false);
end $$;

create or replace function public.efectivo_mes(p jsonb)
returns jsonb language sql stable security invoker set search_path = public as $$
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
     where d.forma = 'efectivo' and (par.suc is null or v.sucursal_id = par.suc)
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
$$;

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
                when r.tipo = 'ingreso' then format('Ingreso a caja · %s', r.concepto)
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
