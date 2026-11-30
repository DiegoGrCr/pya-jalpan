-- =============================================================================
-- Proveedores: marcas (líneas) que maneja cada proveedor. Un proveedor puede manejar muchas marcas y una
-- marca puede venir de varios proveedores. Se guardan con guardar_proveedor (marcas y marcas_nuevas).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create table if not exists public.proveedor_marcas (
  proveedor_id uuid not null references public.proveedores(id) on delete cascade,
  marca_id     uuid not null references public.marcas(id) on delete cascade,
  primary key (proveedor_id, marca_id)
);
create index if not exists proveedor_marcas_marca on public.proveedor_marcas (marca_id);
alter table public.proveedor_marcas enable row level security;
revoke all on public.proveedor_marcas from anon;
revoke insert, update, delete, truncate on public.proveedor_marcas from authenticated;
grant select on public.proveedor_marcas to authenticated;
drop policy if exists proveedor_marcas_sel on public.proveedor_marcas;
create policy proveedor_marcas_sel on public.proveedor_marcas for select to authenticated using (true);

create or replace function public.guardar_proveedor(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id','')::uuid; v_rfc text := nullif(upper(trim(p->>'rfc')), ''); v_n text; v_m uuid;
begin
  perform exigir(tiene_permiso('administrar') or tiene_permiso('recibir_mercancia'), 'No tienes permiso para editar proveedores');
  perform exigir(length(trim(coalesce(p->>'nombre',''))) > 0, 'Escribe el nombre del proveedor');
  perform exigir(v_rfc is null or v_rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$', 'El RFC no es válido');
  perform exigir(not exists (select 1 from proveedores where lower(nombre) = lower(trim(p->>'nombre')) and id is distinct from v_id),
                 'Ya existe un proveedor con ese nombre');
  if v_id is null then
    insert into proveedores (nombre, rfc, contacto, telefono, correo, dias_credito)
    values (trim(p->>'nombre'), v_rfc, nullif(trim(p->>'contacto'),''), nullif(trim(p->>'telefono'),''), nullif(trim(p->>'correo'),''),
            coalesce(nullif(p->>'dias_credito','')::int, 0))
    returning id into v_id;
  else
    update proveedores set nombre = trim(p->>'nombre'), rfc = v_rfc,
           contacto = case when p ? 'contacto' then nullif(trim(p->>'contacto'),'') else contacto end,
           telefono = nullif(trim(p->>'telefono'),''), correo = nullif(trim(p->>'correo'),''),
           dias_credito = coalesce(nullif(p->>'dias_credito','')::int, dias_credito), activo = coalesce((p->>'activo')::boolean, activo)
     where id = v_id;
    perform exigir(found, 'Proveedor no encontrado');
  end if;
  -- Marcas (líneas) que maneja: si vienen, se reemplazan; las nuevas por nombre se dan de alta
  if p ? 'marcas' or p ? 'marcas_nuevas' then
    delete from proveedor_marcas where proveedor_id = v_id;
    insert into proveedor_marcas (proveedor_id, marca_id)
    select v_id, m.id from marcas m where m.id in (select (x)::uuid from jsonb_array_elements_text(coalesce(p->'marcas','[]')) x)
    on conflict do nothing;
    for v_n in select distinct trim(x) from jsonb_array_elements_text(coalesce(p->'marcas_nuevas','[]')) x where length(trim(x)) > 0 loop
      select id into v_m from marcas where lower(nombre) = lower(v_n);
      if v_m is null then insert into marcas (nombre) values (v_n) returning id into v_m; end if;
      insert into proveedor_marcas (proveedor_id, marca_id) values (v_id, v_m) on conflict do nothing;
    end loop;
  end if;
  return jsonb_build_object('proveedor_id', v_id);
end $$;

revoke execute on function public.guardar_proveedor(jsonb) from public, anon;
grant execute on function public.guardar_proveedor(jsonb) to authenticated;

commit;
