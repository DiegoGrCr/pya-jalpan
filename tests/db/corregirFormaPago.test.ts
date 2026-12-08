/** 0074: corregir la forma de pago de un pago ya registrado. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, key, q, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const venta = (pagos: object[]) => rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, tipo: "contado",
  partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 2, precio_unitario: 360 }], pagos });
const pagoDe = async (ventaId: string) => (await q(`select id, forma, importe, referencia from venta_pagos where venta_id = $1`, [ventaId]))[0];

describe("corregir forma de pago", () => {
  it("cambia efectivo por tarjeta y el corte lo refleja", async () => {
    const a = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    const v = await venta([{ forma: "efectivo", importe: 1000 }]);   // 720 en efectivo (cambio 280)
    const pg = await pagoDe(v.venta_id);
    await rpc(s.cajeroA, "corregir_forma_pago", { pago_id: pg.id, forma: "tarjeta_debito", referencia: "1234" });
    expect(await pagoDe(v.venta_id)).toMatchObject({ forma: "tarjeta_debito", referencia: "1234", importe: "720.00" });
    const b = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    expect(Number(b.efectivo_esperado)).toBe(Number(a.efectivo_esperado));
    expect(Number(b.total_general)).toBe(Number(a.total_general) + 720);
    const [h] = await q(`select antes, despues from bitacora where accion = 'forma_pago' and entidad_id = $1`, [v.venta_id]);
    expect(h.antes.forma).toBe("efectivo");
    expect(h.despues.forma).toBe("tarjeta_debito");
  });

  it("no se puede después de cerrar el corte ni en ventas canceladas", async () => {
    const v = await venta([{ forma: "efectivo", importe: 720 }]);
    const pg = await pagoDe(v.venta_id);
    const v2 = await venta([{ forma: "efectivo", importe: 720 }]);
    await asUser(s.cajeroA, (c) => c.query(`select public.cancelar_venta($1, 'Prueba')`, [v2.venta_id]));
    await expect(rpc(s.cajeroA, "corregir_forma_pago", { pago_id: (await pagoDe(v2.venta_id)).id, forma: "transferencia" })).rejects.toThrow(/cancelada/);
    const r = await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
    await rpc(s.cajeroA, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: Math.max(Number(r.efectivo_esperado), 0) });
    await expect(rpc(s.cajeroA, "corregir_forma_pago", { pago_id: pg.id, forma: "transferencia" })).rejects.toThrow(/corte/);
  });

  it("otra sucursal no puede", async () => {
    const v = await venta([{ forma: "efectivo", importe: 720 }]);
    await expect(rpc(s.cajeroB, "corregir_forma_pago", { pago_id: (await pagoDe(v.venta_id)).id, forma: "transferencia" })).rejects.toThrow(/sucursal/);
  });
});
