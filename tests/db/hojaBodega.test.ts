/** 0086: hoja de bodega (lista de productos por bodega; lo escrito se guarda como ajuste por la diferencia). */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { startDb, stopDb, seed, rpc, q, key, stock, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const hoja = (user: string, almacen: string) =>
  asUser(user, async (c) => (await c.query(`select * from public.hoja_bodega($1)`, [almacen])).rows as
    { producto_id: string; sku: string; existencia: string; apartado: string; en_lista: boolean }[]);

describe("hoja de bodega", () => {
  it("todo producto que entra a una bodega queda en su hoja (no los servicios)", async () => {
    await rpc(s.admin, "registrar_ajuste", { almacen_id: s.almA, motivo: "Inicial", origen: "inventario_inicial", idempotency_key: key(),
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.m2, cantidad: 100 }] });
    const h = await hoja(s.cajeroA, s.almA);
    expect(h.map((x) => x.sku)).toEqual(["PIS-001"]);
    expect(Number(h[0].existencia)).toBe(100);
    expect(h[0].en_lista).toBe(true);
    expect(await hoja(s.cajeroA, s.almB)).toEqual([]);
    const r = await rpc(s.admin, "hoja_bodega_agregar", { almacen_id: s.almB, producto_ids: [s.pisoCajas.id, s.servicio.id] });
    expect(r.agregados).toBe(1);
    const hb = await hoja(s.cajeroB, s.almB);
    expect(hb.map((x) => [x.sku, Number(x.existencia), x.en_lista])).toEqual([["PIS-002", 0, true]]);
  });

  it("guarda lo escrito como ajuste por la diferencia; si la existencia cambió mientras se editaba, esa fila no se toca", async () => {
    await rpc(s.admin, "registrar_ajuste", { almacen_id: s.almA, motivo: "Inicial", origen: "inventario_inicial", idempotency_key: key(),
      partidas: [{ producto_id: s.pisoCajas.id, unidad_venta_id: s.pisoCajas.m2, cantidad: 10 }] });
    const clave = key();
    const pago = { almacen_id: s.almA, idempotency_key: clave, partidas: [
      { producto_id: s.piso.id, contado_base: 97.5, visto_base: 100 },
      { producto_id: s.pisoCajas.id, contado_base: 12, visto_base: 8 },      // ya no hay 8: se vendió o recibió algo
    ] };
    const r = await rpc(s.almacenista, "guardar_hoja_bodega", pago);
    expect(r.aplicados).toBe(1);
    expect(r.conflictos).toEqual([expect.objectContaining({ sku: "PIS-002", visto: 8, existencia: 10 })]);
    expect(await stock(s.piso.id, s.almA)).toBeCloseTo(97.5, 6);
    expect(await stock(s.pisoCajas.id, s.almA)).toBe(10);
    const aj = await q(`select origen, motivo, usuario_id, (select array_agg(cantidad_base::float) from ajuste_partidas where ajuste_id = a.id) c from ajustes a where id = $1`, [r.ajuste_id]);
    expect(aj[0]).toEqual({ origen: "hoja_calculo", motivo: "Hoja de bodega Centro", usuario_id: s.almacenista, c: [-2.5] });
    // Reintento del mismo guardado: no se aplica dos veces ni marca conflictos
    const otra = await rpc(s.almacenista, "guardar_hoja_bodega", pago);
    expect(otra).toMatchObject({ repetida: true, ajuste_id: r.ajuste_id, conflictos: [] });
    expect(await stock(s.piso.id, s.almA)).toBeCloseTo(97.5, 6);
    // Ya con la existencia nueva, sí se aplica
    const r2 = await rpc(s.almacenista, "guardar_hoja_bodega", { almacen_id: s.almA, idempotency_key: key(),
      partidas: [{ producto_id: s.pisoCajas.id, contado_base: 12, visto_base: 10 }] });
    expect(r2).toMatchObject({ aplicados: 1, conflictos: [] });
    expect(await stock(s.pisoCajas.id, s.almA)).toBe(12);
  });

  it("sin cambios no crea ajuste; valida cantidades, permiso y sucursal", async () => {
    const r = await rpc(s.admin, "guardar_hoja_bodega", { almacen_id: s.almA, idempotency_key: key(),
      partidas: [{ producto_id: s.pisoCajas.id, contado_base: 12, visto_base: 12 }] });
    expect(r).toMatchObject({ sin_cambios: true, aplicados: 0 });
    await expect(rpc(s.admin, "guardar_hoja_bodega", { almacen_id: s.almA, idempotency_key: key(),
      partidas: [{ producto_id: s.pisoCajas.id, contado_base: 1.5, visto_base: 12 }] })).rejects.toThrow(/entera/);
    await expect(rpc(s.admin, "guardar_hoja_bodega", { almacen_id: s.almA, idempotency_key: key(),
      partidas: [{ producto_id: s.pisoCajas.id, contado_base: -1, visto_base: 12 }] })).rejects.toThrow(/no es válida/);
    await expect(rpc(s.cajeroA, "guardar_hoja_bodega", { almacen_id: s.almA, idempotency_key: key(),
      partidas: [{ producto_id: s.piso.id, contado_base: 1, visto_base: 97.5 }] })).rejects.toThrow(/permiso/);
    await expect(rpc(s.almacenista, "guardar_hoja_bodega", { almacen_id: s.almB, idempotency_key: key(),
      partidas: [{ producto_id: s.pisoCajas.id, contado_base: 1, visto_base: 0 }] })).rejects.toThrow(/No puedes cambiar/);
    await expect(rpc(s.cajeroA, "hoja_bodega_agregar", { almacen_id: s.almA, producto_ids: [s.pisoCajas.id] })).rejects.toThrow(/permiso/);
  });

  it("quitar de la hoja solo sin existencia; un almacén sin movimientos se elimina aunque tenga hoja", async () => {
    await expect(rpc(s.admin, "hoja_bodega_quitar", { almacen_id: s.almA, producto_id: s.piso.id })).rejects.toThrow(/sin existencia/);
    expect(await rpc(s.admin, "hoja_bodega_quitar", { almacen_id: s.almB, producto_id: s.pisoCajas.id })).toEqual({ quitado: true });
    expect(await hoja(s.admin, s.almB)).toEqual([]);

    const nuevo = randomUUID();
    await q(`insert into almacenes (id, sucursal_id, nombre) values ($1, $2, 'Bodega Temporal')`, [nuevo, s.sucA]);
    await rpc(s.admin, "hoja_bodega_agregar", { almacen_id: nuevo, producto_ids: [s.piso.id] });
    expect((await hoja(s.admin, nuevo)).length).toBe(1);
    await asUser(s.admin, (c) => c.query(`select public.eliminar_almacen($1)`, [nuevo]));
    expect(await q(`select 1 from almacenes where id = $1`, [nuevo])).toEqual([]);
  });
});
