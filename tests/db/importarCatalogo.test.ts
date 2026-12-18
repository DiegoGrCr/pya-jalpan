/**
 * Importar productos de otro catálogo (como el Excel con columna IMAGEN): pisos con medida decimal,
 * mallas por caja, boquillas por bote sin precio por kilo y baños por pieza, sin existencia.
 * La foto no viaja al servidor: el navegador la copia después con la respuesta (fila → producto).
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

it("da de alta cada tipo sin existencia y devuelve el producto de cada fila", async () => {
  const filas = [
    { fila: "Pisos 2", nombre: "Piso Ficticio Arena", marca: "Marca Ficticia", categoria: "Pisos", formato: "20.1x30.2",
      presentacion: "piso", piezas_por_caja: "30", m2_por_caja: "1.82", precio_m2: "239" },
    { fila: "Mallas 2", nombre: "Malla Ficticia Azul", marca: "Otra Ficticia", categoria: "Mallas", formato: "30x30",
      presentacion: "unidad", unidad: "CAJA", precio: "289" },
    { fila: "Boquillas 2", nombre: "Boquilla Ficticia Gris", marca: "Boquillas Ficticias", categoria: "Boquilla",
      presentacion: "unidad", unidad: "BOTE", kg_por_bulto: "5", precio_bulto: "249", precio: null },
    { fila: "Baños 2", nombre: "Sanitario Ficticio", marca: "Sanitarios Ficticios", categoria: "Baños",
      presentacion: "unidad", unidad: "PIEZA", precio: "2890", comentarios: "Modelo EJ-1 · Blanco" },
  ];
  const r = await rpc(s.admin, "importar_productos", { idempotency_key: key(), almacen_id: null, filas });
  expect(r).toMatchObject({ creados: 4, actualizados: 0, con_existencia: 0 });
  expect(r.productos.map((x: { fila: string; nuevo: boolean }) => [x.fila, x.nuevo])).toEqual(filas.map((f) => [f.fila, true]));
  const [piso, malla, boq, bano] = r.productos as { producto_id: string; sku: string }[];
  expect(piso.sku).toBe("MAR-2030-001");   // 0084: el SKU usa la medida redondeada
  const u = async (id: string) => q(`select uv.nombre, uv.factor::float, p.precio::float from unidades_venta uv
    left join precios p on p.unidad_venta_id = uv.id where uv.producto_id = $1 order by uv.factor desc, uv.nombre`, [id]);
  expect(await u(piso.producto_id)).toEqual([
    { nombre: "CAJA", factor: 30, precio: 434.98 }, { nombre: "M2", factor: expect.closeTo(16.4835, 3), precio: 239 }, { nombre: "PIEZA", factor: 1, precio: 14.507778 }]);   // 0084: 20.1 × 30.2 cm = 0.060702 m² × 239
  expect(await u(malla.producto_id)).toEqual([{ nombre: "CAJA", factor: 1, precio: 289 }]);
  expect(await u(boq.producto_id)).toEqual([{ nombre: "BOTE", factor: 5, precio: 249 }, { nombre: "KG", factor: 1, precio: null }]);
  expect(await u(bano.producto_id)).toEqual([{ nombre: "PIEZA", factor: 1, precio: 2890 }]);
  expect(await q(`select count(*)::int n from existencias where producto_id = any($1)`, [r.productos.map((x: { producto_id: string }) => x.producto_id)])).toEqual([{ n: 0 }]);

  // Volver a importar el mismo archivo no duplica: se encuentran por nombre + marca + formato
  const r2 = await rpc(s.admin, "importar_productos", { idempotency_key: key(), almacen_id: null, filas });
  expect(r2).toMatchObject({ creados: 0, actualizados: 4 });
  expect(r2.productos.map((x: { sku: string }) => x.sku)).toEqual(r.productos.map((x: { sku: string }) => x.sku));
});
