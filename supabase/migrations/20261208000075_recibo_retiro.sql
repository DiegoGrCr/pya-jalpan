-- =============================================================================
-- Recibo de retiro de efectivo
--  * Folio consecutivo por sucursal (serie = código de sucursal + R, se crea sola).
--  * «Recibí de» (obligatorio) y «Dado a» (opcional; si no se captura se llena a mano en el recibo).
--  * El corte devuelve folio, recibí de y dado a de cada retiro para reimprimir el recibo.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.series drop constraint if exists series_tipo_documento_check;
alter table public.series add constraint series_tipo_documento_check check (tipo_documento in (
  'venta','cotizacion','apartado','abono','entrega','entrada','traspaso',
  'ajuste','conteo','corte','factura','complemento_pago','nota_credito','factura_global','retiro'));

alter table public.retiros_caja add column if not exists serie text;
alter table public.retiros_caja add column if not exists folio bigint;
alter table public.retiros_caja add column if not exists recibi_de text;
alter table public.retiros_caja add column if not exists dado_a text;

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
  perform exigir(v_tipo in ('retiro', 'gasto', 'devolucion'), 'Tipo no válido');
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
          case when v_tipo = 'retiro' then trim(p->>'recibi_de') end, case when v_tipo = 'retiro' then nullif(trim(p->>'dado_a'), '') end)
  returning id into v_id;
  perform registrar_bitacora(v_tipo, 'retiros_caja', v_id::text, null, p);
  return jsonb_build_object('retiro_id', v_id, 'serie', v_serie, 'folio', v_folio, 'repetida', false);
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
                  'serie', r.serie, 'folio', r.folio, 'recibi_de', r.recibi_de, 'dado_a', r.dado_a,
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

commit;
