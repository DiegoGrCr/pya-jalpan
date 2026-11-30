-- =============================================================================
-- Catálogos en PDF de las marcas (o generales de un proveedor), para consultarlos desde el sistema.
--   · Carpeta privada "catalogos" en Supabase Storage (solo usuarios con sesión; se abren con enlace temporal).
--     Máx. 50 MB por archivo, solo PDF.
--   · Tabla catalogos: a qué marca o proveedor pertenece, título, archivo, tamaño, quién y cuándo lo subió.
--   · Suben y borran: administrar, editar productos o recibir mercancía. Todos los usuarios los ven.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create table if not exists public.catalogos (
  id           uuid primary key default gen_random_uuid(),
  marca_id     uuid references public.marcas(id) on delete cascade,
  proveedor_id uuid references public.proveedores(id) on delete cascade,
  titulo       text not null check (length(trim(titulo)) > 0),
  ruta         text not null unique,                 -- ruta dentro de la carpeta "catalogos"
  tamano       bigint,
  subido_por   uuid default auth.uid(),
  subido_en    timestamptz not null default now(),
  check (marca_id is not null or proveedor_id is not null)
);
create index if not exists catalogos_marca on public.catalogos (marca_id);
create index if not exists catalogos_proveedor on public.catalogos (proveedor_id);
alter table public.catalogos enable row level security;
revoke all on public.catalogos from anon;
revoke insert, update, delete, truncate on public.catalogos from authenticated;
grant select on public.catalogos to authenticated;
drop policy if exists catalogos_sel on public.catalogos;
create policy catalogos_sel on public.catalogos for select to authenticated
  using (exists (select 1 from public.perfiles where user_id = auth.uid() and activo));

create or replace function public.puede_catalogos() returns boolean
language sql stable security definer set search_path = public as $$
  select tiene_permiso('administrar') or tiene_permiso('editar_productos') or tiene_permiso('recibir_mercancia');
$$;
grant execute on function public.puede_catalogos() to authenticated;

-- Storage (solo existe en Supabase; en otras bases se omite)
do $$
begin
  if to_regclass('storage.buckets') is null then return; end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('catalogos', 'catalogos', false, 52428800, array['application/pdf'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

  execute 'drop policy if exists catalogos_ver on storage.objects';
  execute 'drop policy if exists catalogos_subir on storage.objects';
  execute 'drop policy if exists catalogos_borrar on storage.objects';
  execute $p$create policy catalogos_ver on storage.objects for select to authenticated
           using (bucket_id = 'catalogos' and exists (select 1 from public.perfiles where user_id = auth.uid() and activo))$p$;
  execute $p$create policy catalogos_subir on storage.objects for insert to authenticated
           with check (bucket_id = 'catalogos' and public.puede_catalogos())$p$;
  execute $p$create policy catalogos_borrar on storage.objects for delete to authenticated
           using (bucket_id = 'catalogos' and public.puede_catalogos())$p$;
end $$;

-- Registrar un catálogo ya subido. p = {marca_id?, proveedor_id?, titulo, ruta, tamano}
create or replace function public.guardar_catalogo(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform exigir(puede_catalogos(), 'No tienes permiso para subir catálogos');
  perform exigir(nullif(p->>'marca_id','') is not null or nullif(p->>'proveedor_id','') is not null, 'Elige la marca o el proveedor del catálogo');
  perform exigir(length(trim(coalesce(p->>'titulo',''))) > 0, 'Escribe el título del catálogo');
  perform exigir(coalesce(p->>'ruta','') ~ '\.pdf$', 'El archivo debe ser PDF');
  insert into catalogos (marca_id, proveedor_id, titulo, ruta, tamano)
  values (nullif(p->>'marca_id','')::uuid, nullif(p->>'proveedor_id','')::uuid, trim(p->>'titulo'), p->>'ruta', nullif(p->>'tamano','')::bigint)
  returning id into v_id;
  perform registrar_bitacora('crear', 'catalogos', v_id::text, null, p);
  return jsonb_build_object('catalogo_id', v_id);
end $$;

-- Quitar un catálogo: borra el registro y devuelve la ruta para borrar el archivo
create or replace function public.borrar_catalogo(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare c catalogos%rowtype;
begin
  perform exigir(puede_catalogos(), 'No tienes permiso para quitar catálogos');
  delete from catalogos where id = p_id returning * into c;
  perform exigir(c.id is not null, 'Catálogo no encontrado');
  perform registrar_bitacora('borrar', 'catalogos', c.id::text, to_jsonb(c), null);
  return c.ruta;
end $$;

revoke execute on function public.guardar_catalogo(jsonb), public.borrar_catalogo(uuid) from public, anon;
grant execute on function public.guardar_catalogo(jsonb), public.borrar_catalogo(uuid) to authenticated;

commit;
