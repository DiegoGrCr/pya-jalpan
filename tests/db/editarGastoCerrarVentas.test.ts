/** 0087: editar un gasto (completo en corte abierto; solo datos contables en corte cerrado) y cerrar varias ventas a la vez. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const gasto = async () => (await rpc(s.cajeroA, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, importe: 300, concepto: "Flete ficticio",
  tipo: "gasto", categoria: "Fletes", forma: "efectivo" })).retiro_id as string;
const leer = async (id: string) => (await q(`select importe::float, forma, categoria, concepto, proveedor, con_factura, factura_folio from retiros_caja where id = $1`, [id]))[0];

describe("editar_gasto", () => {
  it("en corte abierto se corrige todo y queda en la bitácora cómo estaba", async () => {
    const id = await gasto();
    const r = await rpc(s.cajeroA, "editar_gasto", { id, importe: 350.5, categoria: "Papelería", concepto: "Papelería ficticia", forma: "transferencia",
      proveedor: "Papelera Ejemplo", con_factura: true, factura_folio: "abc-1" });
    expect(r.en_corte_cerrado).toBe(false);
    expect(await leer(id)).toEqual({ importe: 350.5, forma: "transferencia", categoria: "Papelería", concepto: "Papelería ficticia",
      proveedor: "Papelera Ejemplo", con_factura: true, factura_folio: "ABC-1" });
    const b = await q(`select antes->>'importe' antes from bitacora where entidad = 'retiros_caja' and entidad_id = $1 and accion = 'editar'`, [id]);
    expect(Number(b[0].antes)).toBe(300);
    await expect(rpc(s.cajeroA, "editar_gasto", { id, importe: 0, categoria: "Fletes", concepto: "x", forma: "efectivo" })).rejects.toThrow(/mayor a cero/);
    await expect(rpc(s.cajeroB, "editar_gasto", { id, importe: 10, categoria: "Fletes", concepto: "x", forma: "efectivo" })).rejects.toThrow(/No puedes modificar/);
    await expect(rpc(s.cajeroA, "editar_gasto", { id, importe: 10, categoria: "Fletes", concepto: "x", forma: "efectivo", fecha: "2999-01-01T12:00:00-06:00" }))
      .rejects.toThrow(/futura/);
  });

  it("en corte cerrado solo cambian categoría, concepto, proveedor y factura", async () => {
    const id = await gasto();
    await rpc(s.cajeroA, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: 0 });
    expect((await q(`select corte_id from retiros_caja where id = $1`, [id]))[0].corte_id).toBeTruthy();
    await expect(rpc(s.cajeroA, "editar_gasto", { id, importe: 299, categoria: "Fletes", concepto: "Flete ficticio", forma: "efectivo" }))
      .rejects.toThrow(/corte cerrado/);
    await expect(rpc(s.cajeroA, "editar_gasto", { id, importe: 300, categoria: "Fletes", concepto: "Flete ficticio", forma: "transferencia" }))
      .rejects.toThrow(/corte cerrado/);
    const ok = await rpc(s.cajeroA, "editar_gasto", { id, importe: 300, categoria: "Mantenimiento", concepto: "Reparación ficticia", forma: "efectivo", con_factura: true });
    expect(ok.en_corte_cerrado).toBe(true);
    expect(await leer(id)).toMatchObject({ importe: 300, forma: "efectivo", categoria: "Mantenimiento", concepto: "Reparación ficticia", con_factura: true });
  });
});

describe("cerrar_ventas", () => {
  const vender = async (user: string, suc: string, alm: string) => (await rpc(user, "confirmar_venta", {
    idempotency_key: key(), sucursal_id: suc, almacen_id: alm, tipo: "contado", cliente_id: s.cliente,
    partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 1, precio_unitario: 360 }], pagos: [{ forma: "efectivo", importe: 360 }],
  })).venta_id as string;

  it("cierra las elegidas y cuenta aparte las ya cerradas y las de otra sucursal", async () => {
    const [a, b, c] = [await vender(s.cajeroA, s.sucA, s.almA), await vender(s.cajeroA, s.sucA, s.almA), await vender(s.cajeroA, s.sucA, s.almA)];
    const otra = await vender(s.cajeroB, s.sucB, s.almB);
    const { asUser } = await import("./setup");
    await asUser(s.cajeroA, (x) => x.query(`select public.cerrar_venta($1)`, [c]));
    const r = await rpc(s.cajeroA, "cerrar_ventas", { venta_ids: [a, b, c, otra, "00000000-0000-0000-0000-000000000000"] });
    expect(r).toEqual({ cerradas: 2, ya_cerradas: 1, canceladas: 0, sin_permiso: 1 });
    const est = await q(`select id, cerrada, cerrada_por from ventas where id = any($1::uuid[])`, [[a, b, otra]]);
    expect(est.filter((x) => x.cerrada).map((x) => x.id).sort()).toEqual([a, b].sort());
    expect(est.find((x) => x.id === a).cerrada_por).toBe(s.cajeroA);
    expect((await q(`select count(*)::int n from bitacora where entidad = 'ventas' and accion = 'cerrar' and entidad_id = any($1)`, [[a, b]]))[0].n).toBe(2);
    await expect(rpc(s.cajeroA, "cerrar_ventas", { venta_ids: [] })).rejects.toThrow(/ninguna venta/);
  });
});
