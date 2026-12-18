-- Sucursal predeterminada de cada usuario (Configuración › Usuarios): es la que sale al capturar ventas,
-- cotizaciones y apartados, en el punto de venta, el corte de caja, los gastos y la recepción.
-- Sin predeterminada se usa la primera por código, como antes.
-- Al quitarle al usuario esa sucursal, la marca se va con ella.
-- Se puede ejecutar más de una vez.

alter table public.usuario_sucursales add column if not exists predeterminada boolean not null default false;
create unique index if not exists usuario_sucursales_una_predeterminada on public.usuario_sucursales (user_id) where predeterminada;

create or replace function public.guardar_usuario(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p->>'user_id')::uuid;
  v_existe boolean;
  v_pred uuid;
begin
  perform exigir(es_admin(), 'Solo un administrador puede administrar usuarios');
  perform exigir(v_id is not null and exists (select 1 from auth.users where id = v_id), 'Usuario no encontrado');
  -- Administradores (y el propietario) solo los administra el propietario
  perform exigir(es_propietario() or (p->>'rol' is distinct from 'administrador'
                   and not exists (select 1 from perfiles where user_id = v_id and (rol = 'administrador' or propietario))),
                 'Solo el propietario de la cuenta puede crear o modificar administradores');
  perform exigir(not (p ? 'rol') or p->>'rol' in ('administrador','gerente','cajero','almacenista','facturacion'), 'Rol no válido');
  perform exigir(v_id <> auth.uid() or ((not p ? 'activo' or (p->>'activo')::boolean)
                                        and (not p ? 'rol' or p->>'rol' = 'administrador')),
                 'No puedes desactivarte ni quitarte el rol de administrador a ti mismo');
  select exists (select 1 from perfiles where user_id = v_id) into v_existe;

  if not v_existe then
    perform exigir(nullif(trim(p->>'nombre'), '') is not null and p ? 'rol', 'Faltan nombre o rol');
    insert into perfiles (user_id, nombre, rol, usuario, activo)
    values (v_id, trim(p->>'nombre'), p->>'rol', nullif(lower(trim(p->>'usuario')), ''), true);
  else
    update perfiles set
      nombre = case when p ? 'nombre' then coalesce(nullif(trim(p->>'nombre'), ''), nombre) else nombre end,
      rol    = coalesce(p->>'rol', rol),
      activo = coalesce((p->>'activo')::boolean, activo)
     where user_id = v_id;
  end if;

  if p ? 'sucursales' then
    perform exigir(not exists (select 1 from jsonb_array_elements_text(p->'sucursales') s
                                where not exists (select 1 from sucursales where id = s::uuid)), 'Sucursal no válida');
    delete from usuario_sucursales where user_id = v_id
      and sucursal_id not in (select s::uuid from jsonb_array_elements_text(p->'sucursales') s);
    insert into usuario_sucursales (user_id, sucursal_id)
      select v_id, s::uuid from jsonb_array_elements_text(p->'sucursales') s
      on conflict do nothing;
  end if;
  perform exigir((select rol from perfiles where user_id = v_id) = 'administrador'
                 or exists (select 1 from usuario_sucursales where user_id = v_id), 'Asigna al menos una sucursal');

  -- Sucursal predeterminada: una de las suyas, o null para ninguna
  if p ? 'sucursal_predeterminada' then
    v_pred := nullif(trim(p->>'sucursal_predeterminada'), '')::uuid;
    perform exigir(v_pred is null or exists (select 1 from usuario_sucursales where user_id = v_id and sucursal_id = v_pred),
                   'La sucursal predeterminada debe ser una de las sucursales del usuario');
    -- primero se quita la anterior para no tener dos marcadas a la vez
    update usuario_sucursales set predeterminada = false
     where user_id = v_id and predeterminada and sucursal_id is distinct from v_pred;
    update usuario_sucursales set predeterminada = true
     where user_id = v_id and sucursal_id = v_pred and not predeterminada;
  end if;
end $$;

revoke execute on function public.guardar_usuario(jsonb) from public, anon;
grant execute on function public.guardar_usuario(jsonb) to authenticated;
