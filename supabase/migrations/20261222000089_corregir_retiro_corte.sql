-- =============================================================================
-- 0089 · Corregir el importe de un retiro en un corte de caja ya cerrado
--  Un corte cerrado no se edita, pero si un retiro se capturó mal (p. ej. 18,000 en vez de 18,500) un
--  ADMINISTRADOR puede corregirlo:
--  corregir_retiro_corte(p): p = {retiro_id, importe, efectivo_contado?, motivo}
--   * Solo el último corte cerrado de la sucursal (el corte siguiente empieza con lo contado en este).
--   * Cambia el importe del retiro (el recibo se reimprime con el importe correcto) y recalcula el corte:
--     efectivo esperado = el de antes − (importe nuevo − importe anterior); diferencia = contado − esperado.
--   * efectivo_contado (opcional): si lo que había en caja al cerrar también se anotó mal. El corte en curso
--     toma esta cantidad como efectivo inicial (si no se escribió otra a mano).
--   * Deja una nota en el corte (quién, cuándo, de cuánto a cuánto y por qué) y la bitácora con antes/después.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create or replace function public.corregir_retiro_corte(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r retiros_caja%rowtype; k cortes_caja%rowtype;
  v_imp numeric := round(nullif(p->>'importe','')::numeric, 2);
  v_contado numeric; v_delta numeric; v_esperado numeric; v_motivo text := nullif(trim(coalesce(p->>'motivo','')), '');
  v_res jsonb; v_quien text; v_nota text;
begin
  perform exigir(tiene_permiso('administrar'), 'Solo un administrador puede corregir un corte cerrado');
  select * into r from retiros_caja where id = nullif(p->>'retiro_id','')::uuid for update;
  perform exigir(r.id is not null and r.tipo = 'retiro', 'Retiro no encontrado');
  perform exigir(not r.cancelado, 'El retiro está cancelado');
  perform exigir(r.corte_id is not null, 'Ese retiro todavía está en el corte en curso: cancélalo y regístralo de nuevo');
  select * into k from cortes_caja where id = r.corte_id for update;
  perform exigir(k.hasta = (select max(hasta) from cortes_caja where sucursal_id = k.sucursal_id),
    'Solo se puede corregir el último corte cerrado de la sucursal (los siguientes ya empezaron con su efectivo)');
  perform exigir(v_imp is not null and v_imp > 0, 'El importe debe ser mayor a cero');
  perform exigir(v_motivo is not null, 'Escribe el motivo de la corrección');
  v_contado := coalesce(round(nullif(p->>'efectivo_contado','')::numeric, 2), k.efectivo_contado);
  perform exigir(v_contado >= 0, 'El efectivo contado no puede ser negativo');
  v_delta := v_imp - r.importe;
  perform exigir(v_delta <> 0 or v_contado <> k.efectivo_contado, 'No hay nada que corregir');

  v_esperado := k.efectivo_esperado - v_delta;
  v_res := k.resumen
    || jsonb_build_object('retirado', coalesce((k.resumen->>'retirado')::numeric, 0) + v_delta, 'efectivo_esperado', v_esperado)
    || jsonb_build_object('retiros', (select coalesce(jsonb_agg(case when e->>'id' = r.id::text then e || jsonb_build_object('importe', v_imp) else e end order by o), '[]')
                                        from jsonb_array_elements(coalesce(k.resumen->'retiros', '[]')) with ordinality t(e, o)));
  select nombre into v_quien from perfiles where user_id = auth.uid();
  v_nota := format('Corrección del %s por %s: %s. Motivo: %s',
    to_char(now() at time zone 'America/Mexico_City', 'DD/MM/YYYY HH24:MI'), coalesce(v_quien, 'administrador'),
    concat_ws('; ',
      case when v_delta <> 0 then format('retiro %s de %s a %s', coalesce(r.serie || ' ' || r.folio, r.concepto),
                                         to_char(r.importe, 'FM$999,999,990.00'), to_char(v_imp, 'FM$999,999,990.00')) end,
      case when v_contado <> k.efectivo_contado then format('efectivo contado de %s a %s',
                                         to_char(k.efectivo_contado, 'FM$999,999,990.00'), to_char(v_contado, 'FM$999,999,990.00')) end),
    v_motivo);

  update retiros_caja set importe = v_imp where id = r.id;
  update cortes_caja set resumen = v_res, efectivo_esperado = v_esperado, efectivo_contado = v_contado,
                         diferencia = v_contado - v_esperado,
                         notas = concat_ws(E'\n', nullif(notas, ''), v_nota)
   where id = k.id;
  perform registrar_bitacora('corregir', 'cortes_caja', k.id::text,
    jsonb_build_object('retiro_id', r.id, 'importe', r.importe, 'efectivo_esperado', k.efectivo_esperado, 'efectivo_contado', k.efectivo_contado, 'diferencia', k.diferencia),
    jsonb_build_object('retiro_id', r.id, 'importe', v_imp, 'efectivo_esperado', v_esperado, 'efectivo_contado', v_contado, 'diferencia', v_contado - v_esperado, 'motivo', v_motivo));
  return jsonb_build_object('corte_id', k.id, 'efectivo_esperado', v_esperado, 'efectivo_contado', v_contado, 'diferencia', v_contado - v_esperado);
end $$;

revoke execute on function public.corregir_retiro_corte(jsonb) from public, anon;
grant execute on function public.corregir_retiro_corte(jsonb) to authenticated;

commit;
