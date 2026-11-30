/** 0066: detalle de cartera por cliente para la lista de clientes. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, key, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

describe("clientes_detalle_cartera", () => {
  it("última compra, total abonado y remisiones con deuda con su historial de abonos", async () => {
    const venta = (n: number) => rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, tipo: "credito", cliente_id: s.clienteCredito,
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: n, precio_unitario: 360, entregar_ahora: false }], pagos: [] });
    const a = await venta(2);
    await rpc(s.cajeroA, "registrar_pago_venta", { idempotency_key: key(), venta_id: a.venta_id, forma: "efectivo", importe: 200 });
    await rpc(s.cajeroA, "registrar_pago_venta", { idempotency_key: key(), venta_id: a.venta_id, forma: "transferencia", importe: 100, referencia: "TRF-1" });
    await venta(1);
    const [r] = await asUser(s.cajeroA, async (c) => (await c.query(`select * from clientes_detalle_cartera($1)`, [[s.clienteCredito]])).rows);
    expect(Number(r.ultima_total)).toBe(360);
    expect(Number(r.abonado)).toBe(300);
    expect(r.remisiones).toHaveLength(2);
    const ra = r.remisiones.find((x: { id: string }) => x.id === a.venta_id);
    expect(Number(ra.saldo)).toBe(420);
    expect(ra.abonos.map((x: { importe: number }) => Number(x.importe))).toEqual([200, 100]);
  });
});
