-- =============================================================================
-- REINICIAR SUCURSALES  ·  ¡BORRA INFORMACIÓN Y NO SE PUEDE DESHACER!
-- No es una migración: se ejecuta a mano, una sola vez, en el SQL Editor de Supabase,
-- DESPUÉS de reiniciar_datos_prueba.sql (la base ya debe estar sin ventas, inventario ni movimientos).
--
-- BORRA: TODAS las sucursales con sus almacenes (bodegas), cajas y series de folios,
--        y la asignación de usuarios a sucursales.
-- CONSERVA: empresa, tu usuario, permisos, listas de precios, categorías, marcas, proveedores
--           y catálogo del SAT.
--
-- Después: Configuración → Sucursales → crear cada sucursal. Al crearla se generan solos su
-- almacén, su caja y sus series de folios (con el código de la sucursal como prefijo), y los
-- administradores quedan asignados a ella.
--
-- Si todavía hay ventas, inventario u otros movimientos, se detiene sin borrar nada.
-- Todo va en una transacción: si algo falla, no se borra nada.
-- =============================================================================
begin;

do $$
declare v_hay text;
begin
  select string_agg(t, ', ') into v_hay from (
    select 'ventas' t where exists (select 1 from public.ventas)
    union all select 'cotizaciones' where exists (select 1 from public.cotizaciones)
    union all select 'apartados' where exists (select 1 from public.apartados)
    union all select 'existencias' where exists (select 1 from public.existencias)
    union all select 'movimientos de inventario' where exists (select 1 from public.movimientos)
    union all select 'recepciones' where exists (select 1 from public.entradas)
    union all select 'traspasos' where exists (select 1 from public.traspasos)
    union all select 'cortes de caja' where exists (select 1 from public.cortes_caja)
    union all select 'gastos y retiros' where exists (select 1 from public.retiros_caja)
  ) x;
  if v_hay is not null then
    raise exception 'Todavía hay datos de operación (%): ejecuta primero reiniciar_datos_prueba.sql. No se borró nada.', v_hay;
  end if;

  if to_regclass('public.envios') is not null then execute 'delete from public.envio_ventas; delete from public.envios'; end if;
  delete from public.producto_almacen;
  update public.clientes set sucursal_id = null where sucursal_id is not null;
  update public.sucursales set almacen_predeterminado_id = null;
  delete from public.usuario_sucursales;
  delete from public.cajas;
  delete from public.series;
  delete from public.almacenes;
  delete from public.sucursales;
end $$;

commit;

-- Comprobación (todo debe salir en 0)
select (select count(*) from public.sucursales) sucursales, (select count(*) from public.almacenes) almacenes,
       (select count(*) from public.cajas) cajas, (select count(*) from public.series) series,
       (select count(*) from public.usuario_sucursales) asignaciones;
