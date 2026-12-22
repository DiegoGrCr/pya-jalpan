/** 0089: un administrador corrige el importe de un retiro (y si hace falta el efectivo contado) del último corte cerrado. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const retiro = async (importe: number) => (await rpc(s.cajeroA, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, importe,
  concepto: "Retiro ficticio", recibi_de: "Cajera Ejemplo", dado_a: "Dueño Ejemplo" })).retiro_id as string;
const corte = async (id: string) => (await q(`select efectivo_esperado::float esperado, efectivo_contado::float contado, diferencia::float, notas,
  (resumen->>'retirado')::float retirado, (resumen->>'efectivo_esperado')::float res_esperado, resumen->'retiros' retiros from cortes_caja where id = $1`, [id]))[0];

describe("corregir_retiro_corte", () => {
  it("corrige el retiro y recalcula el corte; luego también el contado", async () => {
    // efectivo en caja: venta de 2,000 en efectivo
    await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, tipo: "contado",
      partidas: [{ producto_id: s.servicio.id, unidad_venta_id: s.servicio.unidad, cantidad: 4, precio_unitario: 500 }], pagos: [{ forma: "efectivo", importe: 2000 }] });
    const id = await retiro(1000);
    const otro = await retiro(200);
    const c = await rpc(s.cajeroA, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: 800 });
    expect(await corte(c.corte_id)).toMatchObject({ esperado: 800, contado: 800, diferencia: 0, retirado: 1200 });

    await expect(rpc(s.cajeroA, "corregir_retiro_corte", { retiro_id: id, importe: 1100, motivo: "x" })).rejects.toThrow(/administrador/);
    await expect(rpc(s.admin, "corregir_retiro_corte", { retiro_id: id, importe: 1100 })).rejects.toThrow(/motivo/);
    const r = await rpc(s.admin, "corregir_retiro_corte", { retiro_id: id, importe: 1100, motivo: "Se entregaron 1,100" });
    expect(r).toMatchObject({ efectivo_esperado: 700, efectivo_contado: 800, diferencia: 100 });
    const k = await corte(c.corte_id);
    expect(k).toMatchObject({ esperado: 700, contado: 800, diferencia: 100, retirado: 1300, res_esperado: 700 });
    expect(k.retiros.find((x: { id: string }) => x.id === id).importe).toBe(1100);
    expect(k.retiros.find((x: { id: string }) => x.id === otro).importe).toBe(200);
    expect(k.notas).toMatch(/de \$1,000.00 a \$1,100.00.*Motivo: Se entregaron 1,100/);
    expect(Number((await q(`select importe from retiros_caja where id = $1`, [id]))[0].importe)).toBe(1100);

    // lo contado también estaba mal: el corte cuadra y el corte en curso empieza con eso
    await rpc(s.admin, "corregir_retiro_corte", { retiro_id: id, importe: 1100, efectivo_contado: 700, motivo: "En caja había 700" });
    expect(await corte(c.corte_id)).toMatchObject({ esperado: 700, contado: 700, diferencia: 0 });
    expect(Number((await rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA })).efectivo_inicial)).toBe(700);
    expect((await q(`select count(*)::int n from bitacora where entidad = 'cortes_caja' and accion = 'corregir' and entidad_id = $1`, [c.corte_id]))[0].n).toBe(2);
    await expect(rpc(s.admin, "corregir_retiro_corte", { retiro_id: id, importe: 1100, efectivo_contado: 700, motivo: "x" })).rejects.toThrow(/nada que corregir/);
  });

  it("solo el último corte cerrado y solo retiros ya cortados", async () => {
    const id = await retiro(300);
    await expect(rpc(s.admin, "corregir_retiro_corte", { retiro_id: id, importe: 350, motivo: "x" })).rejects.toThrow(/corte en curso/);
    await rpc(s.cajeroA, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: 400 });
    // el retiro del primer corte ya no es del último corte
    const viejo = (await q(`select r.id from retiros_caja r join cortes_caja k on k.id = r.corte_id where r.importe = 1100`))[0].id;
    await expect(rpc(s.admin, "corregir_retiro_corte", { retiro_id: viejo, importe: 1000, motivo: "x" })).rejects.toThrow(/último corte/);
    await expect(rpc(s.admin, "corregir_retiro_corte", { retiro_id: id, importe: 350, motivo: "ok" })).resolves.toMatchObject({ efectivo_contado: 400 });
  });
});
