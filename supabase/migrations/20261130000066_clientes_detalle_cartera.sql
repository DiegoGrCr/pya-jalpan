-- =============================================================================
-- Lista de clientes: por cliente, monto y fecha de la última compra, total abonado (pagos registrados
-- después de la venta) y sus remisiones con deuda o con abonos, cada una con su historial de abonos.
-- clientes_detalle_cartera(ids[]) con los permisos del usuario (security invoker).
-- Se puede ejecutar más de una vez.
-- =============================================================================
create or replace function public.clientes_detalle_cartera(p_ids uuid[])
returns table (cliente_id uuid, ultima_total numeric, ultima_fecha timestamptz, abonado numeric, remisiones jsonb)
language sql stable security invoker set search_path = public as $$
  select c.id,
         u.total, u.fecha,
         coalesce((select sum(pg.importe) from venta_pagos pg join ventas v on v.id = pg.venta_id
                    where v.cliente_id = c.id and v.estado = 'confirmada' and pg.usuario_id is not null), 0),
         coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'serie', v.serie, 'folio', v.folio, 'fecha', v.fecha, 'total', v.total,
                                                       'pagado', v.pagado, 'saldo', v.saldo, 'vencimiento', v.vencimiento,
                                                       'abonos', coalesce((select jsonb_agg(jsonb_build_object('fecha', pg.fecha, 'forma', pg.forma, 'importe', pg.importe,
                                                                                                                 'referencia', pg.referencia) order by pg.fecha)
                                                                            from venta_pagos pg where pg.venta_id = v.id and pg.usuario_id is not null), '[]'))
                              order by v.fecha desc)
                     from (select * from ventas v
                            where v.cliente_id = c.id and v.estado = 'confirmada'
                              and (v.saldo > 0 or exists (select 1 from venta_pagos pg where pg.venta_id = v.id and pg.usuario_id is not null))
                            order by v.fecha desc limit 30) v), '[]')
    from unnest(p_ids) as i(id)
    join clientes c on c.id = i.id
    left join lateral (select v.total, v.fecha from ventas v where v.cliente_id = c.id and v.estado = 'confirmada' order by v.fecha desc limit 1) u on true;
$$;
revoke execute on function public.clientes_detalle_cartera(uuid[]) from public, anon;
grant execute on function public.clientes_detalle_cartera(uuid[]) to authenticated;
