-- =============================================================================
-- 1) Existencias: ordenar por registro (más recientes / más antiguos) o por cantidad (mayor / menor).
--    p.orden: 'marca' (por omisión) | 'reciente' | 'antiguo' | 'mayor' | 'menor'
-- 2) Catálogos: además de subir el PDF, se puede guardar solo un enlace (no ocupa espacio en la base).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create or replace function public.existencias_consulta(p jsonb)
returns table (producto_id uuid, sku text, nombre text, formato text, presentacion text, unidad_base text,
               piezas_por_caja integer, m2_por_caja numeric, marca text, categoria text, activo boolean,
               costo numeric, total numeric, apartado numeric, por_almacen jsonb, total_filas bigint)
language sql stable security invoker set search_path = public as $$
  with par as (
    select nullif(trim(p->>'texto'), '') texto, nullif(p->>'marca_id','')::uuid marca, nullif(p->>'categoria_id','')::uuid cat,
           nullif(p->>'almacen_id','')::uuid alm, coalesce(p->>'filtro', '') filtro, coalesce((p->>'inactivos')::boolean, false) inactivos,
           least(coalesce(nullif(p->>'limite','')::int, 50), 5000) lim, coalesce(nullif(p->>'desplazamiento','')::int, 0) desp,
           coalesce(nullif(p->>'orden',''), 'marca') orden
  ),
  base as (
    select pr.id, pr.sku, pr.nombre, pr.formato, pr.presentacion, pr.unidad_base, pr.piezas_por_caja, pr.m2_por_caja,
           ma.nombre marca, cat.nombre categoria, pr.activo, pr.creado_en,
           coalesce(nullif(pr.costo_promedio, 0), pr.ultimo_costo, 0) costo,
           coalesce((select sum(e.cantidad) from existencias e, par where e.producto_id = pr.id and (par.alm is null or e.almacen_id = par.alm)), 0) total,
           coalesce((select sum(e.apartado) from existencias e, par where e.producto_id = pr.id and (par.alm is null or e.almacen_id = par.alm)), 0) apartado,
           coalesce((select jsonb_agg(jsonb_build_object('almacen_id', e.almacen_id, 'cantidad', e.cantidad, 'apartado', e.apartado))
                       from existencias e where e.producto_id = pr.id and (e.cantidad <> 0 or e.apartado <> 0)), '[]') por_almacen
      from productos pr
      left join marcas ma on ma.id = pr.marca_id
      left join categorias cat on cat.id = pr.categoria_id, par
     where pr.tipo = 'producto'
       and (par.inactivos or pr.activo)
       and (par.texto is null or pr.sku ilike '%' || par.texto || '%' or pr.nombre ilike '%' || par.texto || '%'
            or pr.formato ilike '%' || par.texto || '%' or pr.codigo_barras = par.texto)
       and (par.marca is null or pr.marca_id = par.marca)
       and (par.cat is null or pr.categoria_id = par.cat)
  ),
  filtrada as (
    select b.* from base b, par
     where case par.filtro when 'con' then b.total > 0 when 'sin' then b.total = 0 when 'negativa' then b.total < 0 else true end
  )
  select f.id, f.sku, f.nombre, f.formato, f.presentacion, f.unidad_base, f.piezas_por_caja, f.m2_por_caja, f.marca, f.categoria,
         f.activo, f.costo, f.total, f.apartado, f.por_almacen, count(*) over ()
    from filtrada f, par
   order by
     case when par.orden = 'reciente' then f.creado_en end desc nulls last,
     case when par.orden = 'antiguo'  then f.creado_en end asc nulls last,
     case when par.orden = 'mayor'    then f.total end desc nulls last,
     case when par.orden = 'menor'    then f.total end asc nulls last,
     f.marca nulls last, f.formato nulls last, f.nombre
   limit (select lim from par) offset (select desp from par);
$$;
revoke execute on function public.existencias_consulta(jsonb) from public, anon;
grant execute on function public.existencias_consulta(jsonb) to authenticated;

-- Catálogos por enlace
alter table public.catalogos add column if not exists url text;
alter table public.catalogos alter column ruta drop not null;
alter table public.catalogos drop constraint if exists catalogos_archivo_o_enlace;
alter table public.catalogos add constraint catalogos_archivo_o_enlace check (ruta is not null or url is not null);
alter table public.catalogos drop constraint if exists catalogos_url_valida;
alter table public.catalogos add constraint catalogos_url_valida check (url is null or url ~* '^https?://');

-- p = {marca_id?, proveedor_id?, titulo, ruta? (PDF subido) | url? (enlace), tamano?}
create or replace function public.guardar_catalogo(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_url text := nullif(trim(p->>'url'), ''); v_ruta text := nullif(p->>'ruta', '');
begin
  perform exigir(puede_catalogos(), 'No tienes permiso para subir catálogos');
  perform exigir(nullif(p->>'marca_id','') is not null or nullif(p->>'proveedor_id','') is not null, 'Elige la marca o el proveedor del catálogo');
  perform exigir(length(trim(coalesce(p->>'titulo',''))) > 0, 'Escribe el título del catálogo');
  perform exigir(v_ruta is not null or v_url is not null, 'Sube el PDF o pega el enlace del catálogo');
  perform exigir(v_ruta is null or v_ruta ~ '\.pdf$', 'El archivo debe ser PDF');
  perform exigir(v_url is null or v_url ~* '^https?://', 'El enlace debe empezar con https://');
  insert into catalogos (marca_id, proveedor_id, titulo, ruta, url, tamano)
  values (nullif(p->>'marca_id','')::uuid, nullif(p->>'proveedor_id','')::uuid, trim(p->>'titulo'), v_ruta, case when v_ruta is null then v_url end,
          nullif(p->>'tamano','')::bigint)
  returning id into v_id;
  perform registrar_bitacora('crear', 'catalogos', v_id::text, null, p);
  return jsonb_build_object('catalogo_id', v_id);
end $$;
revoke execute on function public.guardar_catalogo(jsonb) from public, anon;
grant execute on function public.guardar_catalogo(jsonb) to authenticated;

commit;
