-- =============================================================================
-- Concepto genérico (CVG): además de PIEZA se puede vender por M2 o por CAJA. No mueve inventario, así que las
-- tres unidades son independientes (factor 1). Se puede ejecutar más de una vez.
-- =============================================================================
begin;

insert into public.unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
select p.id, u.nombre, 1, false, u.clave, u.orden
  from public.productos p
 cross join (values ('M2', 'MTK', 1), ('CAJA', 'XBX', 2)) u(nombre, clave, orden)
 where p.tipo = 'servicio' and p.nombre_libre
on conflict (producto_id, nombre) do update set activa = true;

commit;
