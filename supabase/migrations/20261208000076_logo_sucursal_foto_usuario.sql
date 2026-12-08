-- =============================================================================
-- Logo por sucursal y foto de perfil del usuario
--  * sucursales.logo: imagen (data URL) que se usa en la impresión del corte de caja y en el recibo de
--    retiro de esa sucursal; sin logo se usa el primero de Configuración › Empresa. Lo cambia quien
--    tenga el permiso «administrar».
--  * perfiles.foto: foto del usuario (data URL pequeña) para el círculo de «Mi cuenta». Cada quien
--    cambia la suya; un administrador puede cambiar la de cualquiera.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.sucursales add column if not exists logo text;
alter table public.sucursales drop constraint if exists sucursales_logo_check;
alter table public.sucursales add constraint sucursales_logo_check check (logo is null or (logo like 'data:image/%' and length(logo) <= 600000));

alter table public.perfiles add column if not exists foto text;
alter table public.perfiles drop constraint if exists perfiles_foto_check;
alter table public.perfiles add constraint perfiles_foto_check check (foto is null or (foto like 'data:image/%' and length(foto) <= 200000));

-- p: {sucursal_id, logo (null para quitarlo)}
create or replace function public.guardar_logo_sucursal(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform exigir(tiene_permiso('administrar'), 'No tienes permiso para cambiar el logo de la sucursal');
  update sucursales set logo = nullif(p->>'logo', '') where id = (p->>'sucursal_id')::uuid;
  perform exigir(found, 'Sucursal no encontrada');
  perform registrar_bitacora('logo', 'sucursales', p->>'sucursal_id', null, jsonb_build_object('logo', nullif(p->>'logo', '') is not null));
end $$;

-- p: {user_id, foto (null para quitarla)}
create or replace function public.cambiar_foto_usuario(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform exigir(es_admin() or (p->>'user_id')::uuid = auth.uid(), 'Solo puedes cambiar tu propia foto');
  update perfiles set foto = nullif(p->>'foto', '') where user_id = (p->>'user_id')::uuid;
  perform exigir(found, 'Usuario no encontrado');
end $$;

revoke execute on function public.guardar_logo_sucursal(jsonb), public.cambiar_foto_usuario(jsonb) from public, anon;
grant execute on function public.guardar_logo_sucursal(jsonb), public.cambiar_foto_usuario(jsonb) to authenticated;

commit;
