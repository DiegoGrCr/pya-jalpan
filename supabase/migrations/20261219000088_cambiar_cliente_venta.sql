-- =============================================================================
-- 0088 · Cambiar el cliente de una venta y dejarla por cobrar
--  Para errores de captura: la nota se hizo a «Público en general» (o a otro cliente) y como pagada,
--  pero era de un cliente que se la lleva por cobrar.
--  cambiar_cliente_venta(p): p = {venta_id, cliente_id?, por_cobrar?: 'credito' | 'pendiente'}
--   * cliente_id: el cliente correcto (si no se manda, se queda el mismo).
--   * por_cobrar: quita los pagos registrados en efectivo, tarjeta o transferencia y deja el total como saldo:
--       'credito'   → venta a crédito, vence a los días de crédito del cliente contados desde la fecha de la venta
--                     (revisa bloqueo, saldo vencido y límite de crédito, salvo permiso «otorgar_credito»);
--       'pendiente' → contado con saldo pendiente (sin plazo), como «Contado con abono».
--     Si el cliente sí dejó algo, después se registra ese abono con «Registrar pago».
--  Reglas:
--   * La venta debe estar confirmada, abierta (no cerrada) y sin facturar; el usuario debe operar su sucursal.
--   * Quitar pagos requiere el permiso «cancelar_ventas» (es lo mismo que cancelar y volver a capturar) y que
--     ningún pago haya entrado en un corte de caja cerrado (ese efectivo ya se contó); tampoco si la venta
--     tiene devoluciones de dinero. El corte en curso se ajusta solo (lee los pagos).
--   * No se cambia el cliente si la venta se pagó con saldo a favor o con el anticipo de un apartado
--     (ese dinero es del cliente original).
--   * Queda en la actividad de la venta y en la bitácora (cómo estaba y cómo quedó).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create or replace function public.cambiar_cliente_venta(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v ventas%rowtype; c_ant clientes%rowtype; c_nvo clientes%rowtype; v_sc record;
  v_modo text := nullif(p->>'por_cobrar', '');
  v_quitado numeric := 0; v_pagado numeric; v_saldo numeric; v_tipo text; v_abono boolean; v_venc date;
  v_antes jsonb;
begin
  select * into v from ventas where id = nullif(p->>'venta_id','')::uuid for update;
  perform exigir(v.id is not null, 'Venta no encontrada');
  perform exigir(opera_sucursal(v.sucursal_id), 'No puedes modificar ventas de esta sucursal');
  perform exigir(v.estado = 'confirmada', 'La venta está cancelada');
  perform exigir(not v.cerrada, 'La venta ya está cerrada; ya no se puede cambiar');
  perform exigir(v.factura_uuid is null, 'La venta está facturada; ya no se puede cambiar el cliente');
  perform exigir(v_modo is null or v_modo in ('credito','pendiente'), 'Indica si queda a crédito o con saldo pendiente');

  select * into c_ant from clientes where id = v.cliente_id;
  select * into c_nvo from clientes where id = coalesce(nullif(p->>'cliente_id','')::uuid, v.cliente_id);
  perform exigir(c_nvo.id is not null, 'Cliente no encontrado');
  perform exigir(c_nvo.id = c_ant.id or c_nvo.activo, 'El cliente está inactivo');
  perform exigir(c_nvo.id <> c_ant.id or v_modo is not null, 'No hay nada que cambiar');

  if c_nvo.id <> c_ant.id then
    perform exigir(not exists (select 1 from venta_pagos where venta_id = v.id and forma in ('saldo_favor','anticipo')),
      'La venta se pagó con saldo a favor o con el anticipo de un apartado del cliente actual; no se puede pasar a otro cliente');
    perform exigir(not c_nvo.es_publico_general or v.saldo = 0 and v_modo is null,
      'Una venta con saldo por cobrar necesita un cliente registrado');
  end if;

  v_antes := jsonb_build_object('cliente_id', c_ant.id, 'cliente', coalesce(nullif(c_ant.razon_social, ''), c_ant.nombre),
    'tipo', v.tipo, 'con_abono', v.con_abono, 'pagado', v.pagado, 'saldo', v.saldo, 'vencimiento', v.vencimiento,
    'pagos', (select coalesce(jsonb_agg(jsonb_build_object('forma', forma, 'importe', importe, 'referencia', referencia, 'fecha', fecha) order by fecha), '[]')
                from venta_pagos where venta_id = v.id));

  v_tipo := v.tipo; v_abono := v.con_abono; v_venc := v.vencimiento; v_pagado := v.pagado;
  if v_modo is not null then
    perform exigir(not c_nvo.es_publico_general, 'Para dejarla por cobrar elige o da de alta al cliente');
    perform exigir(tiene_permiso('cancelar_ventas'), 'No tienes permiso para quitar pagos de una venta');
    perform exigir(not exists (select 1 from venta_devoluciones where venta_id = v.id)
                   and not exists (select 1 from devoluciones_producto where venta_id = v.id and destino = 'dinero'),
                   'La venta tiene devoluciones de dinero; ya no se pueden quitar sus pagos');
    perform exigir(not exists (select 1 from venta_pagos where venta_id = v.id
                                 and forma in ('efectivo','tarjeta_debito','tarjeta_credito','transferencia')
                                 and fecha <= coalesce((select max(hasta) from cortes_caja where sucursal_id = v.sucursal_id), '-infinity')),
                   'Algún pago de esta venta ya entró en un corte de caja cerrado (ese dinero ya se contó); no se puede quitar');
    select coalesce(sum(importe), 0) into v_quitado from venta_pagos
     where venta_id = v.id and forma in ('efectivo','tarjeta_debito','tarjeta_credito','transferencia');
    delete from venta_pagos where venta_id = v.id and forma in ('efectivo','tarjeta_debito','tarjeta_credito','transferencia');
    select coalesce(sum(importe), 0) into v_pagado from venta_pagos where venta_id = v.id;
    v_pagado := least(v_pagado, v.total);
    v_saldo := v.total - v_pagado;
    perform exigir(v_saldo > 0, 'La venta no quedaría con saldo por cobrar');

    if v_modo = 'credito' then
      select * into v_sc from saldo_cliente(c_nvo.id);
      perform exigir(not c_nvo.bloqueado or tiene_permiso('otorgar_credito'), 'El cliente está bloqueado para crédito');
      perform exigir(v_sc.vencido = 0 or tiene_permiso('otorgar_credito'), 'El cliente tiene saldo vencido');
      -- saldo_cliente ya incluye lo que esta venta debía si era del mismo cliente
      perform exigir(v_sc.saldo - case when c_nvo.id = c_ant.id then v.saldo else 0 end + v_saldo <= c_nvo.limite_credito
                     or tiene_permiso('otorgar_credito'), 'La venta excede el límite de crédito del cliente');
      v_tipo := 'credito'; v_abono := false;
      v_venc := (v.fecha at time zone 'America/Mexico_City')::date + c_nvo.dias_credito;
    else
      v_tipo := 'contado'; v_abono := true; v_venc := null;
    end if;

    update ventas set cliente_id = c_nvo.id, tipo = v_tipo, con_abono = v_abono, vencimiento = v_venc,
                      pagado = v_pagado, saldo = v_saldo, cambio = 0
     where id = v.id;
  else
    update ventas set cliente_id = c_nvo.id where id = v.id;
  end if;

  perform registrar_bitacora('cliente', 'ventas', v.id::text, v_antes,
    jsonb_build_object('cliente_id', c_nvo.id, 'cliente', coalesce(nullif(c_nvo.razon_social, ''), c_nvo.nombre),
      'tipo', v_tipo, 'con_abono', v_abono, 'por_cobrar', v_modo, 'pagos_quitados', v_quitado,
      'saldo', case when v_modo is null then v.saldo else v_saldo end, 'vencimiento', v_venc));
  return jsonb_build_object('venta_id', v.id, 'cliente_id', c_nvo.id, 'pagos_quitados', v_quitado,
                            'saldo', case when v_modo is null then v.saldo else v_saldo end, 'vencimiento', v_venc);
end $$;

revoke execute on function public.cambiar_cliente_venta(jsonb) from public, anon;
grant execute on function public.cambiar_cliente_venta(jsonb) to authenticated;

commit;
