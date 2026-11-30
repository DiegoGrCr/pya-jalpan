/** 0032: consulta de existencias por producto y almacén. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, asUser, stock, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });
const consulta = (p: object) => asUser(s.cajeroA, async (c) => (await c.query(`select * from public.existencias_consulta($1::jsonb)`, [JSON.stringify(p)])).rows);

describe("existencias_consulta", () => {
  it("total por producto, por almacén y filtros", async () => {
    const todas = await consulta({ texto: "Ficticio" });
    const piso = todas.find((r) => r.producto_id === s.piso.id);
    expect(Number(piso.total)).toBeCloseTo((await stock(s.piso.id, s.almA)) + (await stock(s.piso.id, s.almB)), 6);
    const soloA = await consulta({ texto: "Ficticio", almacen_id: s.almA });
    expect(Number(soloA.find((r) => r.producto_id === s.piso.id).total)).toBeCloseTo(await stock(s.piso.id, s.almA), 6);
    expect((await consulta({ filtro: "negativa" })).every((r) => Number(r.total) < 0)).toBe(true);
    expect(Number(todas[0].total_filas)).toBe(todas.length);
  });
});

describe("existencias_consulta: orden (0063)", () => {
  it("por cantidad (mayor y menor) y por registro (más reciente primero)", async () => {
    const { q: consulta } = await import("./setup");
    const llamar = (p: object) => consulta(`select sku, total::float8 total from existencias_consulta($1::jsonb)`, [JSON.stringify({ limite: 50, ...p })]);
    const tot = (await llamar({ orden: "mayor" })).map((x) => Number(x.total));
    expect([...tot].sort((a, b) => b - a)).toEqual(tot);
    expect((await llamar({ orden: "menor" })).map((x) => Number(x.total))).toEqual([...tot].sort((a, b) => a - b));
    await consulta(`update productos set creado_en = now() + interval '1 day' where sku = 'PIS-002'`);
    expect((await llamar({ orden: "reciente" }))[0].sku).toBe("PIS-002");
  });
});
