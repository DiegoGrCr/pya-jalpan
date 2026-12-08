-- =============================================================================
-- Corregir la forma de pago de un pago ya registrado en una venta
--  * Para errores de captura (se cobró con tarjeta y se registró efectivo, etc.). Cambia la forma y la
--    referencia; el importe no cambia.
--  * Solo entre efectivo, tarjeta de débito, tarjeta de crédito y transferencia.
--  * No se puede si: la venta está cancelada o facturada, el pago ya entró en un corte de caja cerrado
--    (el corte ya se cuadró con esa forma) o la venta tiene devoluciones de dinero.
--  * Queda en la actividad de la venta (antes → después) y en la bitácora.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

-- p: {pago_id, forma, referencia?}
create or replace function public.corregir_forma_pago(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pg venta_pagos%rowtype; v ventas%rowtype; v_forma text := nullif(p->>'forma', ''); v_ref text := nullif(trim(coalesce(p->>'referencia', '')), '');
begin
  select * into pg from venta_pagos where id = (p->>'pago_id')::uuid for update;
  perform exigir(pg.id is not null, 'Pago no encontrado');
  select * into v from ventas where id = pg.venta_id for update;
  perform exigir(opera_sucursal(v.sucursal_id), 'No puedes modificar ventas de esta sucursal');
  perform exigir(v.estado = 'confirmada', 'La venta está cancelada');
  perform exigir(v.factura_uuid is null, 'La venta está facturada; la forma de pago ya va en la factura');
  perform exigir(pg.forma in ('efectivo','tarjeta_debito','tarjeta_credito','transferencia'), 'Este pago no se puede cambiar (es de saldo a favor o anticipo)');
  perform exigir(v_forma in ('efectivo','tarjeta_debito','tarjeta_credito','transferencia'), 'Forma de pago no válida');
  perform exigir(pg.fecha > coalesce((select max(hasta) from cortes_caja where sucursal_id = v.sucursal_id), '-infinity'),
                 'Ese pago ya está en un corte de caja cerrado; ya no se puede cambiar');
  perform exigir(not exists (select 1 from venta_devoluciones where venta_id = v.id)
                 and not exists (select 1 from devoluciones_producto where venta_id = v.id and destino = 'dinero'),
                 'La venta tiene devoluciones de dinero; ya no se puede cambiar la forma de pago');
  if v_forma = pg.forma and v_ref is not distinct from pg.referencia then
    return jsonb_build_object('pago_id', pg.id, 'sin_cambios', true);
  end if;
  update venta_pagos set forma = v_forma, referencia = v_ref where id = pg.id;
  perform registrar_bitacora('forma_pago', 'ventas', v.id::text,
                             jsonb_build_object('pago_id', pg.id, 'forma', pg.forma, 'referencia', pg.referencia),
                             jsonb_build_object('pago_id', pg.id, 'forma', v_forma, 'referencia', v_ref, 'importe', pg.importe));
  return jsonb_build_object('pago_id', pg.id, 'sin_cambios', false);
end $$;

revoke execute on function public.corregir_forma_pago(jsonb) from public, anon;
grant execute on function public.corregir_forma_pago(jsonb) to authenticated;

commit;
