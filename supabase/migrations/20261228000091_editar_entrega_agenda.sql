-- =============================================================================
-- Al editar una nota se respeta «Entregado / Por entregar» en los renglones que ya tenía (antes solo valía
-- en los nuevos), y el envío «Por programar» de la Agenda se quita solo cuando la nota ya no tiene material
-- por entregar. Los envíos que ya tienen día no se tocan. Se puede ejecutar más de una vez.
-- =============================================================================
begin;

create or replace function public.editar_venta(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v ventas%rowtype; v_cli clientes%rowtype; v_incl boolean; v_key text := p->>'idempotency_key';
  x jsonb; vp venta_partidas%rowtype; r record; c record; u unidades_venta%rowtype; pr productos%rowtype;
  v_ids uuid[] := '{}'; v_ren int; v_cb numeric; v_costo numeric; v_iva numeric; v_lista_precio numeric; v_antes numeric;
  v_delta numeric; v_falt numeric; v_pid uuid; v_cant numeric; v_precio numeric; v_desc numeric;
  t_sub numeric := 0; t_desc numeric := 0; t_ieps numeric := 0; t_iva numeric := 0; t_tot numeric := 0;
  v_exceso numeric := 0; v_saldo numeric; v_pagado numeric; v_antes_json jsonb;
begin
  perform exigir(length(coalesce(v_key,'')) >= 8, 'Falta la clave de idempotencia');
  perform pg_advisory_xact_lock(hashtextextended('editar:' || v_key, 0));
  if exists (select 1 from bitacora where accion = 'editar' and entidad = 'ventas' and despues->>'clave' = v_key) then
    select * into v from ventas where id = (p->>'venta_id')::uuid;
    return jsonb_build_object('venta_id', v.id, 'total', v.total, 'saldo', v.saldo, 'repetida', true);
  end if;

  select * into v from ventas where id = (p->>'venta_id')::uuid for update;
  perform exigir(v.id is not null, 'Venta no encontrada');
  perform exigir(opera_sucursal(v.sucursal_id), 'No puedes editar ventas de esta sucursal');
  perform exigir(v.estado = 'confirmada', 'La venta está cancelada');
  perform exigir(not v.cerrada, 'La venta ya está cerrada; ya no se puede editar');
  perform exigir(v.factura_uuid is null, 'La venta está facturada; no se puede editar');
  perform exigir(jsonb_typeof(p->'partidas') = 'array' and jsonb_array_length(p->'partidas') > 0, 'La venta debe tener al menos un producto');
  select * into v_cli from clientes where id = v.cliente_id;
  select incluye_impuestos into v_incl from listas_precios where id = v.lista_id;

  v_antes_json := jsonb_build_object('total', v.total, 'partidas',
    (select jsonb_agg(jsonb_build_object('producto_id', producto_id, 'unidad', unidad_nombre, 'cantidad', cantidad, 'precio', precio_unitario, 'descuento', descuento) order by renglon)
       from venta_partidas where venta_id = v.id));

  -- Bloquea existencias de todos los productos involucrados (antes y después)
  perform exigir(not exists (select 1 from jsonb_array_elements(p->'partidas') ea
                              left join almacenes a on a.id = nullif(ea->>'almacen_id','')::uuid
                             where nullif(ea->>'almacen_id','') is not null and (a.id is null or not a.activo)),
                 'Almacén de renglón no válido');
  perform bloquear_existencias((
    select coalesce(jsonb_agg(distinct jsonb_build_object('producto_id', pid, 'almacen_id', aid)), '[]')
      from (select producto_id pid, coalesce(almacen_id, v.almacen_id) aid from venta_partidas where venta_id = v.id
            union select (e->>'producto_id')::uuid, coalesce(nullif(e->>'almacen_id','')::uuid, v.almacen_id) from jsonb_array_elements(p->'partidas') e) t
      join productos pp on pp.id = t.pid where pp.tipo = 'producto'));

  -- Cantidad base anterior por producto y almacén
  create temp table if not exists _antes (producto_id uuid, almacen_id uuid, cb numeric, primary key (producto_id, almacen_id)) on commit drop;
  delete from _antes where true;   -- Supabase (pg_safeupdate) rechaza DELETE sin WHERE
  insert into _antes select producto_id, coalesce(almacen_id, v.almacen_id), sum(cantidad_base) from venta_partidas where venta_id = v.id
   group by producto_id, coalesce(almacen_id, v.almacen_id);

  -- Renglones existentes que se quitan
  for vp in select * from venta_partidas where venta_id = v.id loop
    if not exists (select 1 from jsonb_array_elements(p->'partidas') e where nullif(e->>'partida_id','')::uuid = vp.id) then
      perform exigir(vp.cantidad_entregada = 0, format('No se puede quitar el renglón %s: ya se entregó material', vp.renglon));
      delete from costo_pendiente where venta_partida_id = vp.id;
      delete from venta_partidas where id = vp.id;
    end if;
  end loop;

  -- Renglones nuevos o modificados (se renumeran en el orden recibido)
  update venta_partidas set renglon = renglon + 1000 where venta_id = v.id;
  v_ren := 0;
  for x in select * from jsonb_array_elements(p->'partidas') loop
    v_ren := v_ren + 1;
    select * into u from unidades_venta where id = (x->>'unidad_venta_id')::uuid;
    select * into pr from productos where id = u.producto_id;
    perform exigir(u.id is not null and pr.id = (x->>'producto_id')::uuid, 'Producto o unidad inválidos');
    v_cant := (x->>'cantidad')::numeric; v_precio := (x->>'precio_unitario')::numeric; v_desc := coalesce(nullif(x->>'descuento','')::numeric, 0);
    perform exigir(v_cant > 0, pr.nombre || ': la cantidad debe ser mayor a cero');
    perform exigir(not pr.nombre_libre or nullif(trim(x->>'descripcion'), '') is not null, pr.nombre || ': escribe el nombre del concepto');
    v_cb := cantidad_base_de(v_cant, u.factor, pr.permite_fraccion, pr.nombre);
    v_iva := case when v.sin_iva then 0 else pr.iva_tasa end;
    select * into c from calcular_partida(v_cant, v_precio, v_desc, v_iva, pr.ieps_tasa, v_incl);
    select precio into v_lista_precio from precios where lista_id = v.lista_id and unidad_venta_id = u.id;

    v_pid := nullif(x->>'partida_id','')::uuid;
    if v_pid is not null then
      select * into vp from venta_partidas where id = v_pid and venta_id = v.id;
      perform exigir(vp.id is not null, 'Renglón no encontrado en la venta');
      perform exigir(vp.cantidad_entregada = 0 or vp.unidad_venta_id = u.id, pr.nombre || ': no se puede cambiar la unidad de un renglón ya entregado');
      perform exigir(vp.cantidad_entregada = 0 or coalesce(vp.almacen_id, v.almacen_id) = coalesce(nullif(x->>'almacen_id','')::uuid, v.almacen_id),
                     pr.nombre || ': no se puede cambiar el almacén de un renglón ya entregado');
      perform exigir(v_cant >= vp.cantidad_entregada, format('%s: no puedes dejar menos de lo ya entregado (%s %s)', pr.nombre, vp.cantidad_entregada, vp.unidad_nombre));
      perform exigir(v_precio = vp.precio_unitario or v_precio = v_lista_precio or (pr.precio_libre and v_precio >= 0) or tiene_permiso('modificar_precios'), pr.nombre || ': no tienes permiso para cambiar el precio');
      perform exigir(v_desc <= vp.descuento or tiene_permiso('aplicar_descuentos'), pr.nombre || ': no tienes permiso para aplicar descuentos');
      update venta_partidas set renglon = v_ren, unidad_venta_id = u.id, unidad_nombre = u.nombre, factor = u.factor,
             cantidad = v_cant, cantidad_base = v_cb, precio_unitario = v_precio, descuento = v_desc,
             iva_tasa = v_iva, subtotal = c.subtotal, ieps = c.ieps, iva = c.iva, total = c.total,
             comentario = nullif(trim(x->>'comentario'), ''), almacen_id = coalesce(nullif(x->>'almacen_id','')::uuid, v.almacen_id),
             descripcion = case when pr.nombre_libre then nullif(trim(x->>'descripcion'), '') end,
             -- El botón «Entregado / Por entregar» del renglón también cuenta al editar
             cantidad_entregada = case
               when pr.tipo = 'servicio' or (x->>'entregar_ahora')::boolean then v_cant
               -- estaba entregado completo y se cambió a «Por entregar» (si creció la cantidad, solo falta lo que se agregó)
               when not (x->>'entregar_ahora')::boolean and vp.cantidad_entregada >= vp.cantidad and v_cant <= vp.cantidad_entregada
                 then greatest(vp.cantidad_devuelta, coalesce((select sum(ep.cantidad) from entrega_partidas ep where ep.venta_partida_id = vp.id), 0))
               else cantidad_entregada end
       where id = vp.id;
    else
      perform exigir(pr.activo, pr.nombre || ': el producto está inactivo');
      perform exigir(v_precio = v_lista_precio or (pr.precio_libre and v_precio >= 0) or tiene_permiso('modificar_precios'), pr.nombre || ': no tienes permiso para cambiar el precio');
      perform exigir(v_desc = 0 or tiene_permiso('aplicar_descuentos'), pr.nombre || ': no tienes permiso para aplicar descuentos');
      v_costo := coalesce(costo_venta(pr.id), 0);
      insert into venta_partidas (venta_id, renglon, producto_id, unidad_venta_id, unidad_nombre, factor, cantidad,
        cantidad_base, cantidad_entregada, precio_unitario, precio_lista, descuento, iva_tasa, ieps_tasa,
        subtotal, ieps, iva, total, costo_unitario_base, comentario, almacen_id, descripcion)
      values (v.id, v_ren, pr.id, u.id, u.nombre, u.factor, v_cant, v_cb,
        case when coalesce((x->>'entregar_ahora')::boolean, true) or pr.tipo = 'servicio' then v_cant else 0 end, v_precio, v_lista_precio, v_desc,
        v_iva, pr.ieps_tasa, c.subtotal, c.ieps, c.iva, c.total, v_costo, nullif(trim(x->>'comentario'), ''),
        coalesce(nullif(x->>'almacen_id','')::uuid, v.almacen_id), case when pr.nombre_libre then nullif(trim(x->>'descripcion'), '') end);
    end if;
    t_sub := t_sub + c.subtotal; t_desc := t_desc + v_desc; t_ieps := t_ieps + c.ieps; t_iva := t_iva + c.iva; t_tot := t_tot + c.total;
  end loop;

  -- Inventario: diferencia neta por producto y almacén (mismo documento, tipo 'venta')
  for r in select coalesce(n.producto_id, a.producto_id) producto_id, coalesce(n.almacen_id, a.almacen_id) almacen_id,
                  coalesce(n.cb, 0) - coalesce(a.cb, 0) delta
             from (select producto_id, coalesce(almacen_id, v.almacen_id) almacen_id, sum(cantidad_base) cb from venta_partidas
                    where venta_id = v.id group by producto_id, coalesce(almacen_id, v.almacen_id)) n
             full join _antes a on a.producto_id = n.producto_id and a.almacen_id = n.almacen_id
  loop
    continue when r.delta = 0;
    select * into pr from productos where id = r.producto_id;
    continue when pr.tipo <> 'producto';
    v_costo := coalesce(costo_venta(pr.id), 0);
    v_antes := mover_inventario(pr.id, r.almacen_id, -r.delta, 'venta', 'venta', v.id, v_costo, 'Edición de la venta');
    if r.delta > 0 and v_antes < r.delta then
      v_falt := r.delta - greatest(v_antes, 0);
      update venta_partidas set vendida_sin_existencia = true, faltante_base = coalesce(faltante_base, 0) + v_falt
       where id = (select id from venta_partidas where venta_id = v.id and producto_id = pr.id
                      and coalesce(almacen_id, v.almacen_id) = r.almacen_id order by renglon desc limit 1);
    end if;
  end loop;

  -- Totales, pagos y diferencia
  v_pagado := v.pagado;
  if v_pagado > t_tot then
    v_exceso := v_pagado - t_tot;
    if p->>'diferencia' = 'saldo_favor' then
      perform exigir(not v_cli.es_publico_general, 'Para dejar saldo a favor la venta debe tener un cliente registrado');
      perform mover_saldo_favor(v_cli.id, v_exceso, v.id, format('Ajuste por edición de la venta %s%s', v.serie, v.folio));
    elsif p->>'diferencia' = 'devolver' then
      perform exigir(coalesce(p->>'devolucion_forma','') in ('efectivo','transferencia','tarjeta_debito','tarjeta_credito'), 'Indica cómo se devuelve el dinero');
      insert into venta_devoluciones (venta_id, forma, importe, motivo, usuario_id)
      values (v.id, p->>'devolucion_forma', v_exceso, 'Edición de la venta', auth.uid());
    else
      raise exception 'El nuevo total (%) es menor a lo pagado (%): indica si la diferencia de % se devuelve o queda a favor', t_tot, v_pagado, v_exceso;
    end if;
    v_pagado := t_tot;
  end if;
  v_saldo := t_tot - v_pagado;

  update ventas set subtotal = t_sub, descuento = t_desc, ieps = t_ieps, iva = t_iva, total = t_tot,
                    pagado = v_pagado, saldo = v_saldo,
                    comentarios = case when p ? 'comentarios' then nullif(trim(p->>'comentarios'), '') else comentarios end,
                    orden_compra = case when p ? 'orden_compra' then nullif(trim(p->>'orden_compra'), '') else orden_compra end,
                    con_faltante = exists (select 1 from venta_partidas where venta_id = v.id and vendida_sin_existencia),
                    editada_en = now(), ediciones = ediciones + 1
   where id = v.id;

  perform registrar_bitacora('editar', 'ventas', v.id::text, v_antes_json,
    jsonb_build_object('clave', v_key, 'total', t_tot, 'exceso', v_exceso, 'diferencia', p->>'diferencia',
      'partidas', (select jsonb_agg(jsonb_build_object('producto_id', producto_id, 'unidad', unidad_nombre, 'cantidad', cantidad, 'precio', precio_unitario, 'descuento', descuento) order by renglon)
                     from venta_partidas where venta_id = v.id)));
  return jsonb_build_object('venta_id', v.id, 'total', t_tot, 'saldo', v_saldo, 'exceso', v_exceso, 'repetida', false);
end $$;


-- Cancela los envíos «por programar» de una nota si ninguna de sus notas tiene ya material por entregar
create or replace function public.quitar_envio_sin_pendiente(p_venta uuid)
returns void language plpgsql security definer set search_path = public as $$
declare e record;
begin
  for e in
    select en.id from envios en
     where en.estado = 'por_programar'
       and exists (select 1 from envio_ventas ev where ev.envio_id = en.id and ev.venta_id = p_venta)
       and not exists (select 1 from envio_ventas ev
                         join ventas v on v.id = ev.venta_id and v.estado = 'confirmada'
                         join venta_partidas vp on vp.venta_id = v.id and vp.cantidad_entregada < vp.cantidad
                         join productos pr on pr.id = vp.producto_id and pr.tipo = 'producto'
                        where ev.envio_id = en.id)
  loop
    update envios set estado = 'cancelado', motivo_cancelacion = 'La nota ya no tiene material por entregar', actualizado_en = now() where id = e.id;
    perform registrar_bitacora('estado', 'envios', e.id::text, jsonb_build_object('estado', 'por_programar'),
      jsonb_build_object('estado', 'cancelado', 'motivo', 'La nota ya no tiene material por entregar'));
  end loop;
end $$;
revoke execute on function public.quitar_envio_sin_pendiente(uuid) from public, anon, authenticated;

create or replace function public.trg_envio_sin_pendiente()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform quitar_envio_sin_pendiente(case when tg_op = 'DELETE' then old.venta_id else new.venta_id end);
  return null;
end $$;
-- Se revisa al terminar de guardar, ya con todos los renglones en su estado final
drop trigger if exists envio_sin_pendiente on public.venta_partidas;
create constraint trigger envio_sin_pendiente after delete or update of cantidad, cantidad_entregada on public.venta_partidas
  deferrable initially deferred for each row execute function public.trg_envio_sin_pendiente();

-- Los que ya se quedaron en la Agenda sin nada por entregar
do $$ declare x record; begin
  for x in select distinct ev.venta_id from envio_ventas ev join envios e on e.id = ev.envio_id where e.estado = 'por_programar' loop
    perform quitar_envio_sin_pendiente(x.venta_id);
  end loop;
end $$;

commit;
