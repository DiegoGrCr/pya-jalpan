-- =============================================================================
-- Chat interno.
--  · mensajes: canal 'general' (todos), 'suc:<sucursal_id>' (canal de cada sucursal) o
--    'dm:<user_a>:<user_b>' (directo; los dos ids en orden). Todos los usuarios activos leen y escriben
--    en general y en los de sucursal; un directo solo lo ven sus dos participantes.
--  · chat_lecturas: hasta dónde leyó cada quién cada canal (para el aviso de no leídos).
--  · chat_no_leidos(): no leídos por canal del usuario. chat_marcar_leido(canal).
--  · chat_usuarios(): usuarios activos para los mensajes directos.
--  · actividad_reciente(p): movimientos de las sucursales (ventas, cancelaciones, abonos, devoluciones,
--    recepciones, traspasos, ajustes, gastos y retiros, cortes, apartados, envíos entregados).
--  · Los mensajes se reciben al instante (Supabase Realtime).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create table if not exists public.mensajes (
  id        bigserial primary key,
  canal     text not null check (canal = 'general' or canal ~ '^suc:[0-9a-f-]{36}$' or canal ~ '^dm:[0-9a-f-]{36}:[0-9a-f-]{36}$'),
  autor_id  uuid not null default auth.uid() references public.perfiles(user_id),
  texto     text not null check (length(trim(texto)) between 1 and 2000),
  creado_en timestamptz not null default now(),
  borrado   boolean not null default false
);
create index if not exists mensajes_canal_fecha on public.mensajes (canal, creado_en desc);

create table if not exists public.chat_lecturas (
  user_id     uuid not null references public.perfiles(user_id) on delete cascade,
  canal       text not null,
  leido_hasta timestamptz not null default now(),
  primary key (user_id, canal)
);

-- ¿El usuario actual puede ver / escribir en el canal?
create or replace function public.chat_puede(p_canal text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfiles where user_id = auth.uid() and activo)
     and (p_canal = 'general' or p_canal like 'suc:%'
          or (p_canal like 'dm:%' and position(auth.uid()::text in p_canal) > 0));
$$;
grant execute on function public.chat_puede(text) to authenticated;

alter table public.mensajes enable row level security;
alter table public.chat_lecturas enable row level security;
revoke all on public.mensajes, public.chat_lecturas from anon;
grant select, insert on public.mensajes to authenticated;
grant usage, select on sequence public.mensajes_id_seq to authenticated;
grant select on public.chat_lecturas to authenticated;
drop policy if exists mensajes_ver on public.mensajes;
create policy mensajes_ver on public.mensajes for select to authenticated using (public.chat_puede(canal));
drop policy if exists mensajes_escribir on public.mensajes;
create policy mensajes_escribir on public.mensajes for insert to authenticated
  with check (autor_id = auth.uid() and not borrado and public.chat_puede(canal));
drop policy if exists chat_lecturas_ver on public.chat_lecturas;
create policy chat_lecturas_ver on public.chat_lecturas for select to authenticated using (user_id = auth.uid());

-- Borrar un mensaje propio (queda como «mensaje borrado»)
create or replace function public.chat_borrar(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  update mensajes set borrado = true, texto = '·' where id = p_id and autor_id = auth.uid();
  perform exigir(found, 'Solo puedes borrar tus mensajes');
end $$;

create or replace function public.chat_marcar_leido(p_canal text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform exigir(chat_puede(p_canal), 'Canal no válido');
  insert into chat_lecturas (user_id, canal, leido_hasta) values (auth.uid(), p_canal, now())
  on conflict (user_id, canal) do update set leido_hasta = now();
end $$;

-- No leídos por canal (los mensajes propios no cuentan)
create or replace function public.chat_no_leidos()
returns table (canal text, no_leidos bigint, ultimo timestamptz)
language sql stable security definer set search_path = public as $$
  select m.canal, count(*) filter (where m.creado_en > coalesce(l.leido_hasta, '-infinity') and m.autor_id <> auth.uid() and not m.borrado),
         max(m.creado_en)
    from mensajes m
    left join chat_lecturas l on l.user_id = auth.uid() and l.canal = m.canal
   where chat_puede(m.canal)
     and m.creado_en > now() - interval '60 days'
   group by m.canal;
$$;

create or replace function public.chat_usuarios()
returns table (user_id uuid, nombre text, rol text, sucursales text)
language sql stable security definer set search_path = public as $$
  select p.user_id, p.nombre, p.rol,
         (select string_agg(s.codigo, ', ' order by s.codigo) from usuario_sucursales us join sucursales s on s.id = us.sucursal_id where us.user_id = p.user_id)
    from perfiles p
   where p.activo and exists (select 1 from perfiles yo where yo.user_id = auth.uid() and yo.activo)
   order by p.nombre;
$$;

-- Movimientos de las sucursales. p = {sucursal_id?, antes? (fecha), limite? (100)}
create or replace function public.actividad_reciente(p jsonb)
returns table (fecha timestamptz, tipo text, sucursal_id uuid, sucursal text, usuario text, texto text, importe numeric, enlace text)
language sql stable security definer set search_path = public as $$
  with par as (select nullif(p->>'sucursal_id','')::uuid suc, coalesce(nullif(p->>'antes','')::timestamptz, now() + interval '1 minute') antes,
                      least(coalesce(nullif(p->>'limite','')::int, 100), 300) lim),
  ev as (
    select v.fecha, 'venta' tipo, v.sucursal_id, v.vendedor_id uid,
           format('Venta %s %s · %s', v.serie, v.folio, coalesce(c.razon_social, c.nombre)) texto, v.total importe, '/ventas/' || v.id enlace
      from ventas v join clientes c on c.id = v.cliente_id
    union all
    select v.cancelada_en, 'cancelacion', v.sucursal_id, v.cancelada_por, format('Canceló la venta %s %s', v.serie, v.folio), v.total, '/ventas/' || v.id
      from ventas v where v.cancelada_en is not null
    union all
    select pg.fecha, 'abono', v.sucursal_id, pg.usuario_id, format('Abono a %s %s · %s', v.serie, v.folio, coalesce(c.razon_social, c.nombre)), pg.importe, '/ventas/' || v.id
      from venta_pagos pg join ventas v on v.id = pg.venta_id join clientes c on c.id = v.cliente_id where pg.usuario_id is not null
    union all
    select d.fecha, 'devolucion', v.sucursal_id, d.usuario_id, format('Devolución de la venta %s %s · %s', v.serie, v.folio, d.motivo), d.importe, '/ventas/' || v.id
      from devoluciones_producto d join ventas v on v.id = d.venta_id
    union all
    select e.fecha, 'recepcion', e.sucursal_id, e.usuario_id, format('Recepción %s %s · %s', e.serie, e.folio, coalesce(pv.nombre, 'sin proveedor')), e.total, '/inventarios/recepcion/' || e.id
      from entradas e left join proveedores pv on pv.id = e.proveedor_id
    union all
    select t.enviado_en, 'traspaso', t.sucursal_id, t.enviado_por, format('Envió el traspaso %s %s a %s', t.serie, t.folio, ad.nombre), null::numeric, '/inventarios/traspasos'
      from traspasos t join almacenes ad on ad.id = t.almacen_destino
    union all
    select t.recibido_en, 'traspaso', ad.sucursal_id, t.recibido_por, format('Recibió el traspaso %s %s de %s', t.serie, t.folio, ao.nombre), null, '/inventarios/traspasos'
      from traspasos t join almacenes ad on ad.id = t.almacen_destino join almacenes ao on ao.id = t.almacen_origen where t.recibido_en is not null
    union all
    select a.fecha, 'ajuste', a.sucursal_id, a.usuario_id, format('%s %s %s · %s', case a.origen when 'conteo' then 'Conteo físico' else 'Ajuste de inventario' end, a.serie, a.folio, a.motivo), null, '/inventarios/ajustes'
      from ajustes a
    union all
    select r.fecha, r.tipo, r.sucursal_id, r.usuario_id,
           case when r.tipo = 'gasto' then format('Gasto · %s · %s', coalesce(r.categoria, 'Sin categoría'), r.concepto) else format('Retiro de caja · %s', r.concepto) end,
           r.importe, '/finanzas/gastos'
      from retiros_caja r where not r.cancelado
    union all
    select k.hasta, 'corte', k.sucursal_id, k.usuario_id,
           format('Corte de caja %s %s%s', k.serie, k.folio, case when k.diferencia <> 0 then format(' · diferencia %s', to_char(k.diferencia, 'FM$999,999,990.00')) else '' end),
           k.total_general, '/finanzas/corte'
      from cortes_caja k
    union all
    select ap.fecha, 'apartado', ap.sucursal_id, ap.vendedor_id, format('Apartado %s %s · %s', ap.serie, ap.folio, coalesce(c.razon_social, c.nombre)), ap.total, '/ventas/apartados/' || ap.id
      from apartados ap join clientes c on c.id = ap.cliente_id
    union all
    select en.entregado_en, 'envio', en.sucursal_id, en.entregado_por, format('Entregó el envío #%s a %s', en.numero, en.destino), null, '/agenda'
      from envios en where en.estado = 'entregado' and en.entregado_en is not null
  )
  select ev.fecha, ev.tipo, ev.sucursal_id, coalesce(s.codigo || ' - ' || s.nombre, ''), coalesce(pf.nombre, ''), ev.texto, ev.importe, ev.enlace
    from ev
    cross join par
    left join sucursales s on s.id = ev.sucursal_id
    left join perfiles pf on pf.user_id = ev.uid
   where ev.fecha < par.antes and ev.fecha > now() - interval '90 days'
     and (par.suc is null or ev.sucursal_id = par.suc)
     and exists (select 1 from perfiles yo where yo.user_id = auth.uid() and yo.activo)
   order by 1 desc
   limit (select lim from par);
$$;

revoke execute on function public.chat_borrar(bigint), public.chat_marcar_leido(text), public.chat_no_leidos(), public.chat_usuarios(), public.actividad_reciente(jsonb) from public, anon;
grant execute on function public.chat_borrar(bigint), public.chat_marcar_leido(text), public.chat_no_leidos(), public.chat_usuarios(), public.actividad_reciente(jsonb) to authenticated;

-- Mensajes al instante (solo en Supabase)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mensajes') then
    execute 'alter publication supabase_realtime add table public.mensajes';
  end if;
end $$;

commit;
