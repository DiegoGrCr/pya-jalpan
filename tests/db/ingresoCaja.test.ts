/** 0080: ingreso de efectivo a la caja (p. ej. cambio en monedas y billetes chicos). */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, key, q, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const ingresar = (uid: string, extra: object = {}) => rpc(uid, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, tipo: "ingreso",
  importe: 500, concepto: "Cambio en monedas", recibi_de: "Encargado de ejemplo", ...extra });

describe("ingreso de efectivo a la caja", () => {
  it("suma al efectivo esperado, no al total general, y se marca al cerrar el corte", async () => {
    const a = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    const i = await ingresar(s.cajeroA);
    const b = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    expect(Number(b.efectivo_esperado)).toBe(Number(a.efectivo_esperado) + 500);
    expect(Number(b.total_general)).toBe(Number(a.total_general));
    expect(Number(b.ingresado)).toBe(500);
    expect(b.ingresos[0]).toMatchObject({ concepto: "Cambio en monedas", recibi_de: "Encargado de ejemplo" });
    // no es retiro ni gasto
    expect(Number(b.retirado)).toBe(Number(a.retirado));
    expect(Number(b.gastado)).toBe(Number(a.gastado));
    // el histórico de efectivo no lo cuenta
    const meses = await asUser(s.admin, (c) => c.query(`select public.efectivo_mes('{}'::jsonb) r`));
    const tot = (meses.rows[0].r as { retirado: number; entro: number }[]).reduce((x, m) => x + Number(m.retirado) + Number(m.entro), 0);
    expect(tot).toBe(0);
    await rpc(s.admin, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: b.efectivo_esperado });
    const [{ corte_id }] = await q(`select corte_id from retiros_caja where id = $1`, [i.retiro_id]);
    expect(corte_id).toBeTruthy();
    const c = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    expect(c.ingresos).toHaveLength(0);
  });

  it("siempre es efectivo y se puede cancelar con el corte abierto", async () => {
    await expect(ingresar(s.cajeroA, { forma: "transferencia" })).rejects.toThrow(/efectivo/);
    const i = await ingresar(s.cajeroA, { recibi_de: "" });
    await asUser(s.cajeroA, (c) => c.query(`select public.cancelar_retiro($1)`, [i.retiro_id]));
    const r = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    expect(r.ingresos).toHaveLength(0);
  });
});
