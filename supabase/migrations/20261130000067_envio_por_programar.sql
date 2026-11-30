-- =============================================================================
-- Agenda: al guardar una venta con material para entregar después (renglón sin «Ent.»), se crea solo
-- un envío «Por programar» (sin día) ligado a la nota, para que en la Agenda se le ponga día, destino e
-- instrucciones. Si la venta se cancela, ese envío pendiente se cancela también.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.envios alter column fecha drop not null;
alter table public.envios drop constraint if exists envios_estado_check;
alter table public.envios add constraint envios_estado_check check (estado in ('por_programar','programado','en_ruta','entregado','cancelado'));
alter table public.envios drop constraint if exists envios_fecha_por_programar;
alter table public.envios add constraint envios_fecha_por_programar check (fecha is not null or estado in ('por_programar','cancelado'));

-- Crea el envío pendiente cuando entra un renglón que no se entrega ahora (si la nota aún no tiene envío)
create or replace function public.trg_envio_por_programar()
returns trigger language plpgsql security definer set search_path = public as $$
declare v ventas%rowtype; c clientes%rowtype; v_id uuid; pr productos%rowtype;
begin
  if new.cantidad_entregada >= new.cantidad then return new; end if;
  select * into pr from productos where id = new.producto_id;
  if pr.tipo <> 'producto' then return new; end if;
  if exists (select 1 from envio_ventas ev join envios e on e.id = ev.envio_id where ev.venta_id = new.venta_id and e.estado <> 'cancelado') then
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
drop trigger if exists envio_por_programar on public.venta_partidas;
create trigger envio_por_programar after insert or update of cantidad_entregada, cantidad on public.venta_partidas
  for each row execute function public.trg_envio_por_programar();

-- Venta cancelada: su envío pendiente (sin salir) se cancela, si no lleva otras notas vigentes
create or replace function public.trg_envio_venta_cancelada()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.estado = 'cancelada' and old.estado <> 'cancelada' then
    update envios e set estado = 'cancelado', motivo_cancelacion = 'Se canceló la venta', actualizado_en = now()
     where e.estado in ('por_programar','programado')
       and exists (select 1 from envio_ventas ev where ev.envio_id = e.id and ev.venta_id = new.id)
       and not exists (select 1 from envio_ventas ev join ventas o on o.id = ev.venta_id
                        where ev.envio_id = e.id and o.id <> new.id and o.estado = 'confirmada');
  end if;
  return new;
end $$;
drop trigger if exists envio_venta_cancelada on public.ventas;
create trigger envio_venta_cancelada after update of estado on public.ventas
  for each row execute function public.trg_envio_venta_cancelada();

create or replace function public.guardar_envio(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id','')::uuid; v_antes envios%rowtype; v_cli uuid := nullif(p->>'cliente_id','')::uuid; v_ex uuid;
begin
  perform exigir(exists (select 1 from perfiles where user_id = auth.uid() and activo), 'Usuario no autorizado');
  perform exigir(not es_contabilidad(), 'Tu usuario es de solo consulta');
  perform exigir(nullif(p->>'fecha','') is not null, 'Indica el día del envío');
  perform exigir(length(trim(coalesce(p->>'destino',''))) > 0, 'Indica el destino');
  perform exigir(coalesce(p->>'prioridad','normal') in ('baja','normal','alta','urgente'), 'Prioridad no válida');
  -- el cliente, si no se indica, es el de la primera nota (si no es Público en general)
  if v_cli is null then
    select v.cliente_id into v_cli from ventas v join clientes c on c.id = v.cliente_id
     where v.id in (select (x)::uuid from jsonb_array_elements_text(coalesce(p->'ventas','[]')) x) and not c.es_publico_general limit 1;
  end if;

  if v_id is null then
    select id into v_ex from envios where idempotency_key = p->>'idempotency_key';
    if v_ex is not null then return jsonb_build_object('envio_id', v_ex, 'repetida', true); end if;
    insert into envios (sucursal_id, cliente_id, fecha, hora, destino, direccion, contacto, telefono, prioridad, chofer, vehiculo, contenido, notas, idempotency_key)
    values (nullif(p->>'sucursal_id','')::uuid, v_cli, (p->>'fecha')::date, nullif(trim(p->>'hora'),''), trim(p->>'destino'), nullif(trim(p->>'direccion'),''),
            nullif(trim(p->>'contacto'),''), nullif(trim(p->>'telefono'),''), coalesce(p->>'prioridad','normal'), nullif(trim(p->>'chofer'),''),
            nullif(trim(p->>'vehiculo'),''), nullif(trim(p->>'contenido'),''), nullif(trim(p->>'notas'),''), p->>'idempotency_key')
    returning id into v_id;
    perform registrar_bitacora('crear', 'envios', v_id::text, null, p);
  else
    select * into v_antes from envios where id = v_id for update;
    perform exigir(v_antes.id is not null, 'Envío no encontrado');
    perform exigir(v_antes.estado in ('por_programar','programado','en_ruta'), 'Un envío ' || v_antes.estado || ' ya no se edita');
    update envios set sucursal_id = nullif(p->>'sucursal_id','')::uuid, cliente_id = v_cli, fecha = (p->>'fecha')::date, hora = nullif(trim(p->>'hora'),''),
           destino = trim(p->>'destino'), direccion = nullif(trim(p->>'direccion'),''), contacto = nullif(trim(p->>'contacto'),''),
           telefono = nullif(trim(p->>'telefono'),''), prioridad = coalesce(p->>'prioridad','normal'), chofer = nullif(trim(p->>'chofer'),''),
           vehiculo = nullif(trim(p->>'vehiculo'),''), contenido = nullif(trim(p->>'contenido'),''), notas = nullif(trim(p->>'notas'),''),
           actualizado_por = auth.uid(), actualizado_en = now(),
           -- al ponerle día, un envío «por programar» queda programado
           estado = case when estado = 'por_programar' then 'programado' else estado end
     where id = v_id;
    delete from envio_ventas where envio_id = v_id;
    perform registrar_bitacora('editar', 'envios', v_id::text, to_jsonb(v_antes), p);
  end if;

  insert into envio_ventas (envio_id, venta_id)
  select v_id, v.id from ventas v where v.id in (select (x)::uuid from jsonb_array_elements_text(coalesce(p->'ventas','[]')) x)
  on conflict do nothing;
  -- Los envíos «por programar» que se crearon solos para estas notas quedan absorbidos por este envío
  delete from envios e where e.estado = 'por_programar' and e.id <> v_id
     and exists (select 1 from envio_ventas ev where ev.envio_id = e.id)
     and not exists (select 1 from envio_ventas ev where ev.envio_id = e.id
                      and ev.venta_id not in (select venta_id from envio_ventas where envio_id = v_id));
  return jsonb_build_object('envio_id', v_id, 'numero', (select numero from envios where id = v_id), 'repetida', false);
end $$;

revoke execute on function public.guardar_envio(jsonb) from public, anon;
grant execute on function public.guardar_envio(jsonb) to authenticated;

commit;
