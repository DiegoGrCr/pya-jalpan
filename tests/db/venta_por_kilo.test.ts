/** 0071: adhesivos y boquillas por bulto y por kilo; cambiar cómo se vende mientras no tenga uso. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, stock, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const unidades = async (id: string) => Object.fromEntries((await q(
  `select u.nombre, u.factor::float f, u.es_base, p.precio::float precio from unidades_venta u
     left join precios p on p.unidad_venta_id = u.id where u.producto_id = $1`, [id])).map((x) => [x.nombre, x]));

describe("venta por kilo", () => {
  it("alta con existencia: inventario en kilos, bulto y kilo con su precio; se vende de las dos formas", async () => {
    const r = await rpc(s.admin, "importar_productos", { idempotency_key: key(), almacen_id: s.almA, filas: [
      { fila: 1, nombre: "Adhesivo Ejemplo", presentacion: "unidad", unidad: "BULTO", kg_por_bulto: "20",
        precio_bulto: "200", precio: "12", cantidad: "3", kg_sueltos: "7.5" }] });
    const id = r.productos[0].producto_id;
    const [p] = await q(`select unidad_base, kg_por_bulto::float kg, permite_fraccion from productos where id = $1`, [id]);
    expect(p).toEqual({ unidad_base: "KG", kg: 20, permite_fraccion: true });
    const u = await unidades(id);
    expect(u.BULTO).toMatchObject({ f: 20, es_base: false, precio: 200 });
    expect(u.KG).toMatchObject({ f: 1, es_base: true, precio: 12 });
    expect(await stock(id, s.almA)).toBe(67.5);   // 3 × 20 + 7.5

    const ids = Object.fromEntries((await q(`select nombre, id from unidades_venta where producto_id = $1`, [id])).map((x) => [x.nombre, x.id]));
    await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
      partidas: [{ producto_id: id, unidad_venta_id: ids.BULTO, cantidad: 1, precio_unitario: 200 },
                 { producto_id: id, unidad_venta_id: ids.KG, cantidad: 2.5, precio_unitario: 12 }],
      pagos: [{ forma: "efectivo", importe: 230 }] });
    expect(await stock(id, s.almA)).toBe(45);      // 67.5 − 20 − 2.5

    // Ya tiene uso: no se puede quitar «por kilo», pero sí cambiar el precio
    await expect(rpc(s.admin, "guardar_producto", { id, nombre: "Adhesivo Ejemplo", presentacion: "unidad", unidad: "BULTO", precio: "210" }))
      .rejects.toThrow(/no se puede cambiar cómo se vende/);
    await rpc(s.admin, "guardar_producto", { id, nombre: "Adhesivo Ejemplo", presentacion: "unidad", unidad: "BULTO", kg_por_bulto: "20", precio: "13", precio_bulto: "210" });
    expect((await unidades(id)).BULTO.precio).toBe(210);
  });

  it("sin uso se puede cambiar cómo se vende (bulto → por kilo → piso)", async () => {
    const r = await rpc(s.admin, "guardar_producto", { nombre: "Boquilla Ejemplo", presentacion: "unidad", unidad: "BULTO", precio: "150" });
    const id = r.producto_id;
    await rpc(s.admin, "guardar_producto", { id, nombre: "Boquilla Ejemplo", presentacion: "unidad", unidad: "BULTO", kg_por_bulto: "5", precio: "35", precio_bulto: "150" });
    let u = await unidades(id);
    expect(Object.keys(u).sort()).toEqual(["BULTO", "KG"]);
    expect(u.KG).toMatchObject({ es_base: true, precio: 35 });
    expect(u.BULTO).toMatchObject({ f: 5, precio: 150 });
    expect((await q(`select clave_sat_unidad from productos where id = $1`, [id]))[0].clave_sat_unidad).toBe("KGM");

    await rpc(s.admin, "guardar_producto", { id, nombre: "Boquilla Ejemplo", presentacion: "piso", piezas_por_caja: "4", m2_por_caja: "1.44", precio_m2: "100" });
    u = await unidades(id);
    expect(Object.keys(u).sort()).toEqual(["CAJA", "M2", "PIEZA"]);
    const [p] = await q(`select unidad_base, kg_por_bulto, presentacion from productos where id = $1`, [id]);
    expect(p).toEqual({ unidad_base: "PIEZA", kg_por_bulto: null, presentacion: "piso" });
  });

  it("kilos solo con envases (bulto, bote, caja, cubeta, saco)", async () => {
    await expect(rpc(s.admin, "guardar_producto", { nombre: "Llave", presentacion: "unidad", unidad: "PIEZA", kg_por_bulto: "20" }))
      .rejects.toThrow(/solo aplica a productos por bulto, bote, caja, cubeta o saco/);
  });

  it("0072: cargado como PIEZA con existencia inicial → bote de 5 kg; la existencia pasa a kilos", async () => {
    const r = await rpc(s.admin, "importar_productos", { idempotency_key: key(), almacen_id: s.almA, filas: [
      { fila: 1, nombre: "Boquilla Ejemplo Gris", presentacion: "unidad", unidad: "PIEZA", precio: "239", cantidad: "78" }] });
    const id = r.productos[0].producto_id;
    expect(await stock(id, s.almA)).toBe(78);
    await rpc(s.admin, "guardar_producto", { id, nombre: "Boquilla Ejemplo Gris", presentacion: "unidad", unidad: "BOTE",
      kg_por_bulto: "5", precio_bulto: "239", precio: "55" });
    expect(await stock(id, s.almA)).toBe(390);
    const u = await unidades(id);
    expect(Object.keys(u).sort()).toEqual(["BOTE", "KG"]);
    expect(u.BOTE).toMatchObject({ f: 5, precio: 239, es_base: false });
    expect(u.KG).toMatchObject({ es_base: true, precio: 55 });
    const [m] = await q(`select cantidad::float, saldo::float from movimientos where producto_id = $1`, [id]);
    expect(m).toEqual({ cantidad: 390, saldo: 390 });
    expect((await q(`select empaque, unidad_base from productos where id = $1`, [id]))[0]).toEqual({ empaque: "BOTE", unidad_base: "KG" });

    // Con una venta ya no se puede regresar a pieza
    const ids = Object.fromEntries((await q(`select nombre, id from unidades_venta where producto_id = $1`, [id])).map((x) => [x.nombre, x.id]));
    await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
      partidas: [{ producto_id: id, unidad_venta_id: ids.KG, cantidad: 2, precio_unitario: 55 }], pagos: [{ forma: "efectivo", importe: 110 }] });
    expect(await stock(id, s.almA)).toBe(388);
    await expect(rpc(s.admin, "guardar_producto", { id, nombre: "Boquilla Ejemplo Gris", presentacion: "unidad", unidad: "PIEZA", precio: "239" }))
      .rejects.toThrow(/no se puede cambiar cómo se vende/);
    // El envase sí se puede renombrar (bote → cubeta) sin tocar la existencia
    await rpc(s.admin, "guardar_producto", { id, nombre: "Boquilla Ejemplo Gris", presentacion: "unidad", unidad: "CUBETA", kg_por_bulto: "5", precio_bulto: "240", precio: "55" });
    expect(Object.keys(await unidades(id)).sort()).toEqual(["CUBETA", "KG"]);
    expect(await stock(id, s.almA)).toBe(388);
  });
});
