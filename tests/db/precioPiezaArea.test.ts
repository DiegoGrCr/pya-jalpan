/** 0084/0085: precio por pieza con el área real del formato (si cuadra con la caja); SKU con la medida redondeada. */
import { beforeAll, afterAll, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { startDb, stopDb, seed, rpc, q, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const precio = async (id: string, unidad: string) =>
  Number((await q(`select p.precio from precios p join unidades_venta uv on uv.id = p.unidad_venta_id where uv.producto_id = $1 and uv.nombre = $2`, [id, unidad]))[0]?.precio);

it("medida para el SKU y área del formato", async () => {
  const sku = async (f: string | null) => (await q(`select formato_sku($1) as x`, [f]))[0].x;
  expect([await sku("60x60"), await sku("20.1x30.2"), await sku("60.5x60.5"), await sku("119.4x59.6"), await sku("18x60.6"),
    await sku("17.8x17.8"), await sku("35.7x50.2"), await sku("Mosaico 1/2"), await sku(null)])
    .toEqual(["6060", "2030", "6060", "12060", "1860", "1818", "3550", "12", null]);
  const area = async (f: string | null) => (await q(`select area_formato($1)::float as x`, [f]))[0].x;
  expect([await area("60.5x60.5"), await area("18 X 50 cm"), await area("Mosaico"), await area(null)]).toEqual([0.366025, 0.09, null, null]);
});

it("al guardar, la pieza es área real × precio m² y la caja m² por caja × precio m²", async () => {
  const r = await rpc(s.admin, "guardar_producto", { nombre: "Piso Ficticio Rectificado", marca: "Marca Ficticia", categoria: "Pisos",
    formato: "60.5x60.5", presentacion: "piso", piezas_por_caja: "5", m2_por_caja: "1.83", precio_m2: "484.2" });
  expect(r.sku).toBe("MAR-6060-001");
  expect(await precio(r.producto_id, "PIEZA")).toBe(177.229305);
  expect(await precio(r.producto_id, "CAJA")).toBe(886.086);
  expect(await precio(r.producto_id, "M2")).toBe(484.2);
  // Sin medida en el formato: como antes (m² por caja ÷ piezas)
  const sin = await rpc(s.admin, "guardar_producto", { nombre: "Piso Ficticio Sin Medida", presentacion: "piso", piezas_por_caja: "4", m2_por_caja: "1.5", precio_m2: "100" });
  expect(await precio(sin.producto_id, "PIEZA")).toBe(37.5);
});

const fija = (id: string, v: number) => q(`update precios set precio = $2 where unidad_venta_id = (select id from unidades_venta where producto_id = $1 and es_base)`, [id, v]);

it("la migración recalcula los precios por pieza que se calcularon solos y respeta los capturados a mano", async () => {
  const alta = async (nombre: string) => (await rpc(s.admin, "guardar_producto", { nombre, presentacion: "piso", formato: "60x60",
    piezas_por_caja: "5", m2_por_caja: "1.83", precio_m2: "100" })).producto_id as string;
  const calculado = await alta("Piso Ficticio Calculado"), manual = await alta("Piso Ficticio Manual"), noCuadra = await alta("Piso Ficticio No Cuadra");
  // Como quedaron antes de la 0084: medida corregida y pieza = m² por caja ÷ piezas × precio (36.6); otro con precio a mano;
  // otro cuya medida no cuadra con los m² por caja (30x30 = 0.09 m² contra 0.366 m²): se deja como estaba
  await q(`update productos set formato = '60.5x60.5' where id = any($1)`, [[calculado, manual]]);
  await q(`update productos set formato = '30x30' where id = $1`, [noCuadra]);
  await fija(noCuadra, 36.6);
  await fija(calculado, 36.6); await fija(manual, 40);
  const sql = readFileSync("supabase/migrations/20261218000084_precio_pieza_area_real.sql", "utf8");
  await q(sql); await q(sql);
  expect(await precio(calculado, "PIEZA")).toBe(36.6025);
  expect(await precio(manual, "PIEZA")).toBe(40);
  expect(await precio(noCuadra, "PIEZA")).toBe(36.6);
});

it("0085: piezas irregulares (la medida no cuadra con la caja) se cobran con m² por caja ÷ piezas", async () => {
  // la prueba anterior volvió a ejecutar la 0084 (que trae su propia guardar_producto): se deja la versión vigente
  const sql = readFileSync("supabase/migrations/20261218000085_piezas_irregulares.sql", "utf8");
  await q(sql);
  const r = await rpc(s.admin, "guardar_producto", { nombre: "Piso Ficticio Irregular", presentacion: "piso", formato: "34x50",
    piezas_por_caja: "8", m2_por_caja: "1.2", precio_m2: "100" });
  expect(await precio(r.producto_id, "PIEZA")).toBe(15);
  expect(Number((await q(`select area_pieza('34x50', 1.2, 8) as a`))[0].a)).toBe(0.15);
  expect(Number((await q(`select area_pieza('60.5x60.5', 1.83, 5) as a`))[0].a)).toBe(0.366025);
  // Si quedó con el área del formato (guardado entre la 0084 y la 0085), la migración lo regresa
  await fija(r.producto_id, 17);
  await q(sql); await q(sql);
  expect(await precio(r.producto_id, "PIEZA")).toBe(15);
});
