-- =============================================================================
-- Histórico de efectivo (dinero físico) por mes, para el tablero
--  * Entró: cobros de ventas, anticipos/abonos de apartados y abonos a saldo a favor, solo en efectivo.
--  * Salió: devoluciones de dinero en efectivo (ventas, apartados y sin venta) y gastos pagados en efectivo.
--  * Retiros de caja aparte (el dinero sale de la caja pero sigue siendo del negocio: depósito, dueño).
--  * Últimos 24 meses, hora del centro; respeta la sucursal y lo que el usuario puede ver (RLS).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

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
     where not r.cancelado and r.forma = 'efectivo' and (par.suc is null or r.sucursal_id = par.suc)
  ),
  m2 as (select to_char((fecha at time zone 'America/Mexico_City')::date, 'YYYY-MM') mes, clase, importe from mov)
  select coalesce(jsonb_agg(jsonb_build_object('mes', meses.mes,
      'entro', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'entro'), 0),
      'devuelto', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'devuelto'), 0),
      'gastado', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'gastado'), 0),
      'retirado', coalesce((select sum(importe) from m2 where m2.mes = meses.mes and clase = 'retirado'), 0)) order by meses.mes), '[]')
    from meses;
$$;

revoke execute on function public.efectivo_mes(jsonb) from public, anon;
grant execute on function public.efectivo_mes(jsonb) to authenticated;

commit;
