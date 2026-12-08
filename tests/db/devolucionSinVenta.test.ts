/** 0073: devolución de dinero sin venta en el sistema, registrada desde el corte de caja. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, key, q, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const devolver = (uid: string, extra: object = {}) => rpc(uid, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, tipo: "devolucion",
  importe: 250, forma: "efectivo", concepto: "2 cajas de piso dañadas", referencia: "a-100", cliente: "Cliente de ejemplo", ...extra });

describe("devolución sin venta", () => {
  it("sale del efectivo esperado, se lista en el corte y se marca al cerrarlo", async () => {
    const a = await rpc(s.admin, "corte_resumen", { sucursal_id: s.sucA });
    const d = await devolver(s.admin);
    await devolver(s.admin, { importe: 100, forma: "transferencia" });
    const b = await rpc(s.admin, "corte_resumen", { sucursal_id: s.sucA });
    expect(Number(b.efectivo_esperado)).toBe(Number(a.efectivo_esperado) - 250);
    expect(Number(b.total_general)).toBe(Number(a.total_general) - 350);
    expect(b.devoluciones_sin_venta).toHaveLength(2);
    expect(b.devoluciones_sin_venta[0]).toMatchObject({ referencia: "A-100", cliente: "Cliente de ejemplo" });
    expect(b.salidas.some((x: { concepto: string }) => x.concepto === "Devoluciones sin venta")).toBe(true);
    // no cuenta como gasto ni como retiro
    expect(Number(b.gastado)).toBe(Number(a.gastado));
    expect(Number(b.retirado)).toBe(Number(a.retirado));
    await rpc(s.admin, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: Math.max(Number(b.efectivo_esperado), 0) });
    const [{ corte_id }] = await q(`select corte_id from retiros_caja where id = $1`, [d.retiro_id]);
    expect(corte_id).toBeTruthy();
    const c = await rpc(s.admin, "corte_resumen", { sucursal_id: s.sucA });
    expect(c.devoluciones_sin_venta).toHaveLength(0);
  });

  it("pide permiso y el folio de la nota original", async () => {
    await expect(devolver(s.cajeroA)).rejects.toThrow(/permiso/);
    await expect(devolver(s.admin, { referencia: " " })).rejects.toThrow(/folio/);
  });

  it("se puede cancelar mientras el corte siga abierto", async () => {
    const d = await devolver(s.admin);
    await asUser(s.admin, (c) => c.query(`select public.cancelar_retiro($1)`, [d.retiro_id]));
    const r = await rpc(s.admin, "corte_resumen", { sucursal_id: s.sucA });
    expect(r.devoluciones_sin_venta).toHaveLength(0);
  });
});
