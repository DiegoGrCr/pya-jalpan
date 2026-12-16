/** 0082: los gastos con las categorías anteriores pasan a las de la contadora (fijos y variables). */
import { beforeAll, afterAll, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { startDb, stopDb, seed, rpc, q, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

it("reacomoda las categorías anteriores (las partidas en dos, por el concepto) y se puede repetir", async () => {
  const gasto = async (categoria: string, concepto: string) =>
    (await rpc(s.cajeroA, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucA, importe: 10, concepto, tipo: "gasto", categoria, forma: "efectivo" })).retiro_id as string;
  const casos: [string, string, string][] = [
    ["Papelería y limpieza", "Bolsa de basura y cloro", "Artículos de limpieza"],
    ["Papelería y limpieza", "FABULOSO", "Artículos de limpieza"],
    ["Papelería y limpieza", "Cintas", "Papelería y útiles"],
    ["Otros", "Garrafón de agua", "Gastos generales"],
    ["Luz y agua", "Recibo de luz de ejemplo", "Electricidad"],
    ["Luz y agua", "Pago del agua", "Agua"],
    ["Mantenimiento", "Afinación de la camioneta", "Mantenimiento de vehículos"],
    ["Mantenimiento", "Pintura de la bodega", "Gastos de instalación"],
    ["Renta", "Renta de ejemplo", "Rentas"],
    ["Combustible", "Gasolina", "Combustible"],
    ["Flete", "Ya con categoría nueva", "Flete"],
  ];
  const ids = [];
  for (const [c, concepto] of casos) ids.push(await gasto(c, concepto));
  const sql = readFileSync("supabase/migrations/20261216000082_categorias_gasto.sql", "utf8");
  await q(sql); await q(sql);
  const r = await q(`select id, categoria from retiros_caja where id = any($1)`, [ids]);
  const m = new Map(r.map((x: { id: string; categoria: string }) => [x.id, x.categoria]));
  expect(ids.map((id) => m.get(id))).toEqual(casos.map((c) => c[2]));
});
