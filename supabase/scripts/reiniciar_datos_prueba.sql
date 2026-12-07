-- =============================================================================
-- REINICIAR DATOS DE PRUEBA  ·  ¡BORRA INFORMACIÓN Y NO SE PUEDE DESHACER!
-- No es una migración: se ejecuta a mano, una sola vez, en el SQL Editor de Supabase.
--
-- BORRA: ventas, pagos, devoluciones, cotizaciones, apartados, envíos agendados, mensajes del chat, entregas, entradas, traspasos,
--        ajustes, existencias y kardex, cortes de caja, retiros y gastos, movimientos de saldo
--        a favor, bitácora (historial), TODOS los productos (con sus precios y unidades; se vuelven a crear
--        los conceptos genéricos CVG y FLETE) y
--        TODOS los clientes excepto "Público en General" y
--        TODOS los usuarios excepto el propietario (el tuyo; ver «Tu correo» abajo).
-- REINICIA: todos los folios (remisiones, cotizaciones, cortes, etc.) a 1.
-- CONSERVA: empresa, sucursales, almacenes, cajas, tu usuario, permisos por rol, listas de precios,
--           categorías, marcas, proveedores, series (con su prefijo) y catálogo del SAT.
--
-- Todo va en una transacción: si algo falla, no se borra nada.
--
-- ANTES DE EJECUTAR: escribe tu correo en la línea «v_correo» (más abajo). Si no coincide con el
-- usuario propietario (el administrador principal), el script se detiene sin borrar nada.
-- =============================================================================
begin;

-- Movimientos de operación, inventario y productos (truncate no dispara los candados del kardex).
-- Todo en un solo truncate porque las tablas se apuntan entre sí; los envíos (0059) solo si ya existen.
do $$ begin
  execute 'truncate table '
    || case when to_regclass('public.envios') is not null then 'public.envio_ventas, public.envios, ' else '' end
    || case when to_regclass('public.mensajes') is not null then 'public.chat_lecturas, public.mensajes, ' else '' end
    || 'public.venta_pagos, public.venta_devoluciones, public.devoluciones_producto, public.venta_partidas, public.ventas,
        public.cotizacion_partidas, public.cotizaciones,
        public.apartado_pagos, public.apartado_partidas, public.apartados,
        public.entrega_partidas, public.entregas,
        public.entrada_partidas, public.entradas,
        public.traspaso_partidas, public.traspasos,
        public.ajuste_partidas, public.ajustes, public.ajustes_costo_venta, public.costo_pendiente,
        public.movimientos, public.existencias,
        public.retiros_caja, public.cortes_caja,
        public.saldo_favor_movimientos,
        public.bitacora,
        public.precios, public.unidades_venta, public.producto_almacen, public.productos';
end $$;

-- Clientes: solo queda Público en General, sin saldo a favor
delete from public.clientes where not es_publico_general;
update public.clientes set saldo_a_favor = 0 where es_publico_general and saldo_a_favor <> 0;

-- Conceptos genéricos (CVG, FLETE) de vuelta, si ya existe la migración 0044
do $$ begin
  if to_regprocedure('public.asegurar_conceptos_genericos()') is not null then perform public.asegurar_conceptos_genericos(); end if;
end $$;

-- Usuarios: solo queda el propietario (tú)
do $$
declare
  v_correo text := 'ESCRIBE_AQUI_TU_CORREO';   -- <<< tu correo de acceso
  v_id uuid;
begin
  select u.id into v_id
    from auth.users u join public.perfiles p on p.user_id = u.id
   where lower(u.email) = lower(trim(v_correo)) and p.propietario and p.rol = 'administrador';
  if v_id is null then
    raise exception 'El correo «%» no es el del usuario propietario: no se borró nada. Revisa la línea v_correo.', v_correo;
  end if;
  update public.clientes set vendedor_id = null where vendedor_id is not null and vendedor_id <> v_id;
  delete from public.usuario_permisos  where user_id <> v_id;          -- permisos especiales de los demás
  delete from public.usuario_sucursales where user_id <> v_id;
  if to_regclass('public.sesiones_activas') is not null then execute 'delete from public.sesiones_activas'; end if;
  delete from auth.users where id <> v_id;                             -- borra también sus perfiles (en cascada)
  update public.perfiles set activo = true where user_id = v_id;
end $$;

-- Folios desde 1
update public.series set siguiente = 1;

commit;

-- Comprobación (todo debe salir en 0, productos en 2 = CVG y FLETE, clientes en 1, usuarios en 1)
select (select count(*) from public.ventas) ventas, (select count(*) from public.cotizaciones) cotizaciones,
       (select count(*) from public.productos) productos, (select count(*) from public.movimientos) movimientos,
       (select count(*) from public.cortes_caja) cortes, (select count(*) from public.clientes) clientes,
       (select max(siguiente) from public.series) siguiente_folio,
       (select count(*) from public.perfiles) usuarios,
       (select string_agg(u.email, ', ') from auth.users u) correo_que_queda;
