-- =============================================================================
-- Al marcar un envío como «Entregado» en la Agenda, el material pendiente de sus notas queda entregado.
-- Si el envío vuelve a programarse, se deshace solo lo que ese envío entregó. Si la nota va también en otro
-- envío programado o en ruta, se marca hasta que llegue el último. Se puede ejecutar más de una vez.
-- =============================================================================
begin;

-- Lo que entregó cada envío: [{partida_id, venta_id, cantidad}] (nulo: aún no se entrega)
alter table public.envios add column if not exists material_entregado jsonb;

create or replace function public.entregar_material_envio(p_envio uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_mat jsonb; v_n integer; x record;
begin
  perform 1 from ventas where id in (select venta_id from envio_ventas where envio_id = p_envio) order by id for update;
  select coalesce(jsonb_agg(jsonb_build_object('partida_id', vp.id, 'venta_id', v.id, 'cantidad', vp.cantidad - vp.cantidad_entregada)), '[]'),
         count(distinct v.id)
    into v_mat, v_n
    from envio_ventas ev
    join ventas v on v.id = ev.venta_id and v.estado = 'confirmada'
    join venta_partidas vp on vp.venta_id = v.id and vp.cantidad_entregada < vp.cantidad
    join productos pr on pr.id = vp.producto_id and pr.tipo = 'producto'
   where ev.envio_id = p_envio
     and not exists (select 1 from envio_ventas o join envios e on e.id = o.envio_id
                      where o.venta_id = v.id and e.id <> p_envio and e.estado in ('programado','en_ruta'));
  update envios set material_entregado = v_mat where id = p_envio;
  update venta_partidas set cantidad_entregada = cantidad
   where id in (select (m->>'partida_id')::uuid from jsonb_array_elements(v_mat) m);
  for x in select m->>'venta_id' venta, jsonb_agg(m - 'venta_id') partidas from jsonb_array_elements(v_mat) m group by 1 loop
    perform registrar_bitacora('entregar', 'ventas', x.venta, null, jsonb_build_object('envio_id', p_envio, 'partidas', x.partidas));
  end loop;
  return v_n;
end $$;
revoke execute on function public.entregar_material_envio(uuid) from public, anon, authenticated;

create or replace function public.regresar_material_envio(p_envio uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_mat jsonb; x record;
begin
  perform 1 from ventas where id in (select venta_id from envio_ventas where envio_id = p_envio) order by id for update;
  select coalesce(material_entregado, '[]') into v_mat from envios where id = p_envio;
  update envios set material_entregado = null where id = p_envio;
  for x in select vp.id, (m->>'cantidad')::numeric cantidad, vp.venta_id
             from jsonb_array_elements(v_mat) m
             join venta_partidas vp on vp.id = (m->>'partida_id')::uuid
             join ventas v on v.id = vp.venta_id and v.estado = 'confirmada' loop
    -- nunca por debajo de lo que el cliente ya devolvió
    update venta_partidas set cantidad_entregada = least(cantidad_entregada, greatest(cantidad_devuelta, cantidad_entregada - x.cantidad)) where id = x.id;
  end loop;
  for x in select m->>'venta_id' venta, jsonb_agg(m - 'venta_id') partidas from jsonb_array_elements(v_mat) m group by 1 loop
    perform registrar_bitacora('regresar_entrega', 'ventas', x.venta, null, jsonb_build_object('envio_id', p_envio, 'partidas', x.partidas));
  end loop;
end $$;
revoke execute on function public.regresar_material_envio(uuid) from public, anon, authenticated;

-- Cambiar estado. p = {envio_id, estado: 'programado'|'en_ruta'|'entregado'|'cancelado', recibio?, motivo?}
create or replace function public.cambiar_estado_envio(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e envios%rowtype; v_est text := p->>'estado'; v_notas integer := 0;
begin
  perform exigir(exists (select 1 from perfiles where user_id = auth.uid() and activo), 'Usuario no autorizado');
  perform exigir(not es_contabilidad(), 'Tu usuario es de solo consulta');
  select * into e from envios where id = nullif(p->>'envio_id','')::uuid for update;
  perform exigir(e.id is not null, 'Envío no encontrado');
  perform exigir(v_est in ('programado','en_ruta','entregado','cancelado'), 'Estado no válido');
  perform exigir(e.estado <> 'cancelado' or v_est = 'programado', 'El envío está cancelado');
  perform exigir(v_est <> 'cancelado' or length(trim(coalesce(p->>'motivo',''))) > 0, 'Indica el motivo de la cancelación');
  update envios set estado = v_est, actualizado_por = auth.uid(), actualizado_en = now(),
         entregado_en = case when v_est = 'entregado' then now() when v_est in ('programado','en_ruta') then null else entregado_en end,
         entregado_por = case when v_est = 'entregado' then auth.uid() when v_est in ('programado','en_ruta') then null else entregado_por end,
         recibio = case when v_est = 'entregado' then nullif(trim(p->>'recibio'),'') else recibio end,
         motivo_cancelacion = case when v_est = 'cancelado' then trim(p->>'motivo') when v_est = 'programado' then null else motivo_cancelacion end
   where id = e.id;
  if v_est = 'entregado' and e.estado <> 'entregado' then
    v_notas := entregar_material_envio(e.id);
  elsif v_est <> 'entregado' and e.estado = 'entregado' then
    perform regresar_material_envio(e.id);
  end if;
  perform registrar_bitacora('estado', 'envios', e.id::text, jsonb_build_object('estado', e.estado), p);
  return jsonb_build_object('envio_id', e.id, 'estado', v_est, 'notas_entregadas', v_notas);
end $$;
revoke execute on function public.cambiar_estado_envio(jsonb) from public, anon;
grant execute on function public.cambiar_estado_envio(jsonb) to authenticated;

-- Igual que en 0067, pero un envío ya entregado no cuenta: si después se agrega material por entregar, sale en la Agenda
create or replace function public.trg_envio_por_programar()
returns trigger language plpgsql security definer set search_path = public as $$
declare v ventas%rowtype; c clientes%rowtype; v_id uuid; pr productos%rowtype;
begin
  if new.cantidad_entregada >= new.cantidad then return new; end if;
  select * into pr from productos where id = new.producto_id;
  if pr.tipo <> 'producto' then return new; end if;
  if exists (select 1 from envio_ventas ev join envios e on e.id = ev.envio_id where ev.venta_id = new.venta_id and e.estado not in ('cancelado','entregado')) then
    return new;
  end if;
  select * into v from ventas where id = new.venta_id;
  if v.estado <> 'confirmada' then return new; end if;
  select * into c from clientes where id = v.cliente_id;
  insert into envios (sucursal_id, cliente_id, fecha, destino, direccion, telefono, estado, contenido, creado_por)
  values (v.sucursal_id, case when c.es_publico_general then null else c.id end, null,
          coalesce(nullif(trim(c.direccion), ''), 'Por definir'), nullif(trim(c.direccion), ''), nullif(trim(c.telefono), ''),
          'por_programar', format('Material por entregar de la nota %s %s', v.serie, v.folio), auth.uid())
  returning id into v_id;
  insert into envio_ventas (envio_id, venta_id) values (v_id, v.id);
  perform registrar_bitacora('crear', 'envios', v_id::text, null, jsonb_build_object('origen', 'venta con entrega pendiente', 'venta_id', v.id));
  return new;
end $$;

-- Los envíos que ya se habían marcado entregados
do $$ declare x record; begin
  for x in select id from envios where estado = 'entregado' and material_entregado is null order by numero loop
    perform entregar_material_envio(x.id);
  end loop;
end $$;

commit;
