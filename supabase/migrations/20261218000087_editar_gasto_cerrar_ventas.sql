-- =============================================================================
-- 0087 · Editar un gasto y cerrar varias ventas a la vez
--  * editar_gasto(p): corrige un gasto ya registrado (antes solo se podía cancelar y volver a capturar).
--    p = {id, importe, categoria, concepto, forma, fecha?, proveedor?, con_factura?, factura_folio?}
--    - Si el gasto todavía no entra a un corte cerrado: se puede cambiar todo (la fecha, dentro del corte abierto).
--    - Si ya está en un corte cerrado: el importe, la forma de pago y la fecha ya cuadraron la caja y no cambian;
--      sí se pueden corregir categoría, concepto, proveedor y factura (lo que usa la contadora).
--    Queda en la bitácora con cómo estaba antes.
--  * cerrar_ventas(p): cierra de una vez las ventas elegidas (p. ej. las de una semana). p = {venta_ids:[...]}
--    Cerrar solo impide editarla (sigue pudiendo recibir pagos, entregas, devoluciones o cancelarse).
--    Las canceladas, ya cerradas o de sucursales que el usuario no opera se saltan y se cuentan aparte.
-- Se puede ejecutar más de una vez.
-- =============================================================================

create or replace function public.editar_gasto(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r retiros_caja%rowtype;
  v_imp numeric := round(nullif(p->>'importe','')::numeric, 2);
  v_forma text := coalesce(nullif(p->>'forma',''), 'efectivo');
  v_fecha timestamptz := nullif(p->>'fecha','')::timestamptz;
  v_fac boolean := coalesce((p->>'con_factura')::boolean, false);
  v_corte boolean;
begin
  select * into r from retiros_caja where id = nullif(p->>'id','')::uuid for update;
  perform exigir(r.id is not null and r.tipo = 'gasto', 'Gasto no encontrado');
  perform exigir(not r.cancelado, 'El gasto está cancelado');
  perform exigir(opera_sucursal(r.sucursal_id), 'No puedes modificar gastos de esta sucursal');
  perform exigir(v_imp is not null and v_imp > 0, 'El importe debe ser mayor a cero');
  perform exigir(length(trim(coalesce(p->>'concepto',''))) > 0, 'Indica el concepto');
  perform exigir(length(trim(coalesce(p->>'categoria',''))) > 0, 'Elige la categoría del gasto');
  perform exigir(v_forma in ('efectivo','transferencia','tarjeta_debito','tarjeta_credito'), 'Forma de pago no válida');
  v_corte := r.corte_id is not null;
  if v_corte then
    perform exigir(v_imp = r.importe and v_forma = r.forma and (v_fecha is null or v_fecha = r.fecha),
      'El gasto ya está en un corte cerrado: el importe, la forma de pago y la fecha ya no se pueden cambiar (sí la categoría, el concepto, el proveedor y la factura)');
    v_fecha := r.fecha;
  else
    v_fecha := coalesce(v_fecha, r.fecha);
    perform exigir(v_fecha <= now(), 'La fecha no puede ser futura');
    perform exigir(v_fecha > coalesce((select max(hasta) from cortes_caja where sucursal_id = r.sucursal_id), '-infinity'),
                   'Esa fecha ya está en un corte cerrado');
  end if;

  update retiros_caja set importe = v_imp, forma = v_forma, fecha = v_fecha,
         concepto = trim(p->>'concepto'), categoria = trim(p->>'categoria'), proveedor = nullif(trim(p->>'proveedor'), ''),
         con_factura = v_fac, factura_folio = case when v_fac then nullif(upper(trim(p->>'factura_folio')), '') end
   where id = r.id;
  perform registrar_bitacora('editar', 'retiros_caja', r.id::text, to_jsonb(r), p);
  return jsonb_build_object('retiro_id', r.id, 'en_corte_cerrado', v_corte);
end $$;

create or replace function public.cerrar_ventas(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v record; v_cerradas int := 0; v_ya int := 0; v_canc int := 0; v_sin int := 0;
begin
  perform exigir(jsonb_array_length(coalesce(p->'venta_ids','[]')) > 0, 'No elegiste ninguna venta');
  for v in select ve.* from ventas ve
            where ve.id in (select (x #>> '{}')::uuid from jsonb_array_elements(p->'venta_ids') x)
            order by ve.id for update loop
    if not opera_sucursal(v.sucursal_id) then v_sin := v_sin + 1;
    elsif v.estado <> 'confirmada' then v_canc := v_canc + 1;
    elsif v.cerrada then v_ya := v_ya + 1;
    else
      update ventas set cerrada = true, cerrada_en = now(), cerrada_por = auth.uid() where id = v.id;
      perform registrar_bitacora('cerrar', 'ventas', v.id::text, null, null);
      v_cerradas := v_cerradas + 1;
    end if;
  end loop;
  return jsonb_build_object('cerradas', v_cerradas, 'ya_cerradas', v_ya, 'canceladas', v_canc, 'sin_permiso', v_sin);
end $$;

revoke execute on function public.editar_gasto(jsonb), public.cerrar_ventas(jsonb) from public, anon;
grant execute on function public.editar_gasto(jsonb), public.cerrar_ventas(jsonb) to authenticated;
