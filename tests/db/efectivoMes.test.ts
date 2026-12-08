/** 0078: histórico de dinero físico (efectivo) por mes. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

describe("efectivo por mes", () => {
  it("solo cuenta efectivo; gastos restan y retiros van aparte", async () => {
    const venta = (pagos: object[]) => rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, tipo: "contado",
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 2, precio_unitario: 360 }], pagos });
    const mes = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }).slice(0, 7);
    const actual = async () => (await rpc(s.cajeroA, "efectivo_mes", { sucursal_id: s.sucA })).find((x: { mes: string }) => x.mes === mes);
    const a = await actual();
    await venta([{ forma: "efectivo", importe: 1000 }]);                 // entra 720 (cambio 280)
    await venta([{ forma: "tarjeta_debito", importe: 720 }]);            // no cuenta
    await rpc(s.cajeroA, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, tipo: "gasto", importe: 100, concepto: "Agua", categoria: "Otros" });
    await rpc(s.cajeroA, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, importe: 300, concepto: "Depósito", recibi_de: "Caja" });
    const b = await actual();
    expect(Number(b.entro) - Number(a.entro)).toBe(720);
    expect(Number(b.gastado) - Number(a.gastado)).toBe(100);
    expect(Number(b.retirado) - Number(a.retirado)).toBe(300);
    expect(await rpc(s.cajeroA, "efectivo_mes", {})).toHaveLength(24);
  });
});
