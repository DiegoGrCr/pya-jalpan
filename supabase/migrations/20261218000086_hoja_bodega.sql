-- =============================================================================
-- Hoja de bodega (Inventarios › Hoja de bodega): cada bodega tiene su lista de productos y su encargado actualiza
-- ahí lo que hay, como en la hoja de cálculo. La suma de todas las bodegas es el inventario general (Existencias).
--  * producto_almacen (ya existía, vacía): el producto está en la hoja de esa bodega. Todo producto que entra a una
--    bodega (venta, recepción, traspaso, ajuste…) queda en su hoja; también se agregan a mano o desde Excel.
--  * hoja_bodega(almacén): productos de la hoja con su existencia y lo apartado.
--  * guardar_hoja_bodega(p): lo que escribió el encargado se guarda como ajuste (origen 'hoja_calculo') solo por la
--    diferencia, para conservar el kardex: ventas, recepciones y traspasos siguen moviendo la existencia solos.
--    p = {almacen_id, idempotency_key, motivo?, partidas:[{producto_id, contado_base, visto_base}]}
--    Si la existencia cambió desde que se cargó la hoja (visto_base ≠ existencia actual, p. ej. se vendió algo
--    mientras se editaba), esa fila NO se toca y se regresa en «conflictos» para que el encargado la revise.
--  * hoja_bodega_agregar(p) / hoja_bodega_quitar(p): poner o quitar productos de la hoja (quitar solo si están en 0).
--  * existencias se publica en tiempo real: la hoja se actualiza sola con cada venta, recepción o traspaso.
-- Se puede ejecutar más de una vez.
-- =============================================================================

alter table public.producto_almacen add column if not exists creado_en timestamptz not null default now();

-- Todo producto que entra a una bodega queda en su hoja
create or replace function public.trg_existencia_en_hoja()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into producto_almacen (producto_id, almacen_id)
  select new.producto_id, new.almacen_id where exists (select 1 from productos where id = new.producto_id and tipo = 'producto')
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists existencia_en_hoja on public.existencias;
create trigger existencia_en_hoja after insert on public.existencias
  for each row execute function public.trg_existencia_en_hoja();

-- Lo que ya está en cada bodega
insert into public.producto_almacen (producto_id, almacen_id)
select e.producto_id, e.almacen_id from public.existencias e join public.productos p on p.id = e.producto_id
 where p.tipo = 'producto'
on conflict do nothing;

-- Productos de la hoja de una bodega (los de su lista y cualquiera que tenga existencia o apartado ahí)
create or replace function public.hoja_bodega(p_almacen uuid)
returns table (producto_id uuid, sku text, nombre text, formato text, presentacion text, unidad_base text,
               piezas_por_caja integer, m2_por_caja numeric, kg_por_bulto numeric, empaque text, permite_fraccion boolean,
               marca text, categoria text, imagen_url text, activo boolean, ubicacion text,
               existencia numeric, apartado numeric, en_lista boolean)
language sql stable set search_path = public as $$
  select pr.id, pr.sku, pr.nombre, pr.formato, pr.presentacion, pr.unidad_base,
         pr.piezas_por_caja, pr.m2_por_caja::numeric, pr.kg_por_bulto::numeric, pr.empaque, pr.permite_fraccion,
         ma.nombre, ca.nombre, pr.imagen_url, pr.activo, pa.ubicacion,
         coalesce(e.cantidad, 0)::numeric, coalesce(e.apartado, 0)::numeric, pa.producto_id is not null
    from productos pr
    left join producto_almacen pa on pa.producto_id = pr.id and pa.almacen_id = p_almacen
    left join existencias e on e.producto_id = pr.id and e.almacen_id = p_almacen
    left join marcas ma on ma.id = pr.marca_id
    left join categorias ca on ca.id = pr.categoria_id
   where pr.tipo = 'producto'
     and (coalesce(e.cantidad, 0) <> 0 or coalesce(e.apartado, 0) <> 0 or (pa.producto_id is not null and pr.activo))
   order by ca.nombre nulls last, ma.nombre nulls last, pr.formato nulls last, pr.nombre, pr.sku;
$$;

create or replace function public.guardar_hoja_bodega(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_al almacenes%rowtype; r record; v_part jsonb := '[]'; v_conf jsonb := '[]'; v_ex uuid; v_res jsonb;
begin
  perform exigir(length(coalesce(p->>'idempotency_key','')) >= 8, 'Falta la clave de idempotencia');
  -- Reintento del mismo guardado: ya se aplicó (no se vuelve a comparar contra la existencia, que ya cambió)
  select id into v_ex from ajustes where idempotency_key = p->>'idempotency_key';
  if v_ex is not null then
    return jsonb_build_object('ajuste_id', v_ex, 'repetida', true, 'sin_cambios', false, 'conflictos', '[]'::jsonb);
  end if;
  select * into v_al from almacenes where id = nullif(p->>'almacen_id','')::uuid;
  perform exigir(v_al.id is not null, 'Almacén no encontrado');
  perform exigir(opera_almacen(v_al.id), 'No puedes cambiar la hoja de este almacén');
  perform exigir(tiene_permiso('ajustar_inventario'), 'No tienes permiso para ajustar inventario');
  perform exigir(jsonb_array_length(coalesce(p->'partidas','[]')) > 0, 'No hay cambios que guardar');

  perform bloquear_existencias((select coalesce(jsonb_agg(jsonb_build_object('producto_id', x->>'producto_id', 'almacen_id', v_al.id)), '[]')
                                  from jsonb_array_elements(p->'partidas') x));
  for r in select pr.id producto_id, pr.sku, pr.nombre, pr.permite_fraccion,
                  nullif(x->>'contado_base','')::numeric contado, nullif(x->>'visto_base','')::numeric visto,
                  coalesce(e.cantidad, 0) existencia,
                  (select u.id from unidades_venta u where u.producto_id = pr.id and u.es_base) unidad_base
             from jsonb_array_elements(p->'partidas') x
             join productos pr on pr.id = (x->>'producto_id')::uuid
             left join existencias e on e.producto_id = pr.id and e.almacen_id = v_al.id
            where pr.tipo = 'producto' loop
    perform exigir(r.contado is not null and r.contado >= 0, r.sku || ': la cantidad no es válida');
    perform exigir(r.permite_fraccion or r.contado = trunc(r.contado), r.sku || ': la cantidad debe ser entera (piezas completas)');
    if r.visto is not null and abs(r.visto - r.existencia) > 0.000001 then
      v_conf := v_conf || jsonb_build_object('producto_id', r.producto_id, 'sku', r.sku, 'producto', r.nombre,
                                             'visto', r.visto, 'existencia', r.existencia);
      continue;
    end if;
    if r.contado <> r.existencia then
      v_part := v_part || jsonb_build_object('producto_id', r.producto_id, 'unidad_venta_id', r.unidad_base, 'cantidad', r.contado - r.existencia);
    end if;
  end loop;

  if jsonb_array_length(v_part) = 0 then
    return jsonb_build_object('sin_cambios', true, 'aplicados', 0, 'conflictos', v_conf);
  end if;
  v_res := registrar_ajuste(jsonb_build_object('almacen_id', v_al.id, 'origen', 'hoja_calculo', 'idempotency_key', p->>'idempotency_key',
             'motivo', coalesce(nullif(trim(p->>'motivo'), ''), 'Hoja de bodega ' || v_al.nombre), 'partidas', v_part));
  return v_res || jsonb_build_object('sin_cambios', false, 'aplicados', jsonb_array_length(v_part), 'conflictos', v_conf);
end $$;

-- p = {almacen_id, producto_ids:[...]}: pone productos en la hoja de la bodega (sin tocar la existencia)
create or replace function public.hoja_bodega_agregar(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_al uuid := nullif(p->>'almacen_id','')::uuid; v_n int;
begin
  perform exigir(exists (select 1 from almacenes where id = v_al), 'Almacén no encontrado');
  perform exigir(opera_almacen(v_al), 'No puedes cambiar la hoja de este almacén');
  perform exigir(tiene_permiso('ajustar_inventario'), 'No tienes permiso para ajustar inventario');
  insert into producto_almacen (producto_id, almacen_id)
  select pr.id, v_al from productos pr
   where pr.tipo = 'producto' and pr.id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(p->'producto_ids','[]')) x)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('agregados', v_n);
end $$;

-- p = {almacen_id, producto_id}: lo quita de la hoja; solo si en esa bodega no tiene existencia ni apartado
create or replace function public.hoja_bodega_quitar(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_al uuid := nullif(p->>'almacen_id','')::uuid; v_pr uuid := nullif(p->>'producto_id','')::uuid;
begin
  perform exigir(exists (select 1 from almacenes where id = v_al), 'Almacén no encontrado');
  perform exigir(opera_almacen(v_al), 'No puedes cambiar la hoja de este almacén');
  perform exigir(tiene_permiso('ajustar_inventario'), 'No tienes permiso para ajustar inventario');
  perform exigir(not exists (select 1 from existencias where producto_id = v_pr and almacen_id = v_al and (cantidad <> 0 or apartado <> 0)),
                 'Solo se puede quitar de la hoja un producto sin existencia ni apartados en esta bodega');
  delete from producto_almacen where producto_id = v_pr and almacen_id = v_al;
  return jsonb_build_object('quitado', found);
end $$;

revoke execute on function public.hoja_bodega(uuid), public.guardar_hoja_bodega(jsonb),
  public.hoja_bodega_agregar(jsonb), public.hoja_bodega_quitar(jsonb) from public, anon;
grant execute on function public.hoja_bodega(uuid), public.guardar_hoja_bodega(jsonb),
  public.hoja_bodega_agregar(jsonb), public.hoja_bodega_quitar(jsonb) to authenticated;
revoke execute on function public.trg_existencia_en_hoja() from public, anon, authenticated;

-- eliminar_almacen (0029): un almacén sin movimientos se puede eliminar aunque tenga productos en su hoja
create or replace function public.eliminar_almacen(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_al almacenes%rowtype;
begin
  perform exigir(es_propietario(), 'Solo el propietario de la cuenta puede eliminar almacenes');
  select * into v_al from almacenes where id = p_id for update;
  perform exigir(v_al.id is not null, 'Almacén no encontrado');
  perform exigir(not exists (select 1 from sucursales where almacen_predeterminado_id = p_id),
                 'Es el almacén predeterminado de una sucursal: elige otro predeterminado antes de eliminarlo');
  perform exigir(not exists (select 1 from movimientos where almacen_id = p_id),
                 'El almacén ya tiene movimientos de inventario y no se puede eliminar. Desactívalo.');
  perform exigir(not exists (select 1 from existencias where almacen_id = p_id and (cantidad <> 0 or apartado <> 0)),
                 'El almacén tiene existencia y no se puede eliminar.');
  delete from existencias where almacen_id = p_id;
  delete from producto_almacen where almacen_id = p_id;   -- 0086: su hoja de bodega (sin existencia)
  -- Las cajas que apuntaban a este almacén pasan al predeterminado de su sucursal
  update cajas c set almacen_id = s.almacen_predeterminado_id from sucursales s
   where c.almacen_id = p_id and s.id = c.sucursal_id and s.almacen_predeterminado_id is not null;
  begin
    delete from almacenes where id = p_id;
  exception when foreign_key_violation then
    raise exception 'El almacén ya se usó en ventas, traspasos u otros documentos y no se puede eliminar. Desactívalo.';
  end;
  perform registrar_bitacora('eliminar', 'almacenes', p_id::text, to_jsonb(v_al), null);
end $$;

-- Tiempo real: la hoja abierta se entera de cada cambio de existencia
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'existencias') then
    execute 'alter publication supabase_realtime add table public.existencias';
  end if;
end $$;
