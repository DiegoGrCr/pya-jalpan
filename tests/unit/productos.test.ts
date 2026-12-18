/** Plantilla de productos: generar, leer (incluye celdas combinadas como en la hoja actual) y cálculos. */
import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { areaFormato, generarPlantilla, leerExcel, preciosPiso, prefijoSku } from "@/lib/productos";

const archivo = async (b: Blob | ArrayBuffer, nombre = "x.xlsx") =>
  new File([b instanceof Blob ? await b.arrayBuffer() : b], nombre);

describe("Plantilla de productos", () => {
  it("la plantilla generada se lee de vuelta con pisos y otros productos", async () => {
    const [h] = await leerExcel(await archivo(await generarPlantilla()));
    expect(h.nombre).toBe("Productos");
    expect(h.filas).toHaveLength(4);
    expect(h.filas[0]).toMatchObject({ errores: [], datos: { presentacion: "piso", piezas_por_caja: "4", m2_por_caja: "1.44", precio_m2: "289", cajas: "10", piezas_sueltas: "2", formato: "60x60" } });
    // Adhesivo por bulto y por kilo (0071): PRECIO = bulto, PRECIO KG = kilo
    expect(h.filas[2].datos).toMatchObject({ presentacion: "unidad", unidad: "BULTO", kg_por_bulto: "20", precio_bulto: "199", precio: "12", cantidad: "20", kg_sueltos: "7.5" });
  });

  it("lee el formato de la hoja actual: encabezados propios, celdas combinadas y precios con $", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("MarcaX");
    ws.addRow(["FORMATO", "SKU", "DESCRIPCIÓN", "PIEZAS X CAJA", "M² X CAJA", "CAJAS EN EXISTENCIA", "PIEZAS SUELTAS", "PRECIO", "FECHA ACTUALIZACIÓN"]);
    ws.addRow(["18x50", "", "Ejemplo Uno", 11, 0.99, 5, "", "$289.00", ""]);
    ws.addRow(["", "", "Ejemplo Dos", 11, 0.99, 0, 3, 249, ""]);
    ws.addRow(["", "", "Ejemplo Sin Caja", "", "", 1, "", 249, ""]);
    ws.mergeCells("A2:A4");
    const otra = wb.addWorksheet("Otros");
    otra.addRow(["CATEGORÍA", "MARCA", "SKU", "DESCRIPCIÓN", "CANTIDAD", "PRECIO"]);
    otra.addRow(["Adhesivos", "Marca Y", "", "Pegamento Ejemplo", 26, 249]);
    const hojas = await leerExcel(await archivo(await wb.xlsx.writeBuffer() as ArrayBuffer));
    expect(hojas.map((h) => [h.nombre, h.tieneMarca, h.filas.length])).toEqual([["MarcaX", false, 3], ["Otros", true, 1]]);
    const [a, b, c] = hojas[0].filas;
    expect(a.datos).toMatchObject({ formato: "18x50", presentacion: "piso", precio_m2: "289", cajas: "5" });
    expect(b.datos).toMatchObject({ formato: "18x50", piezas_sueltas: "3" });      // celda combinada
    expect(c.datos).toMatchObject({ presentacion: "unidad", unidad: "CAJA", cantidad: "1" });
    expect(c.avisos[0]).toMatch(/formato pero no piezas/);
    expect(hojas[1].filas[0].datos).toMatchObject({ marca: "Marca Y", categoria: "Adhesivos", unidad: "PIEZA", cantidad: "26" });
  });

  it("filas sin precio o con datos de caja incompletos se cargan con aviso, no con error", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("MarcaZ");
    ws.addRow(["FORMATO", "SKU", "DESCRIPCIÓN", "PIEZAS X CAJA", "M² X CAJA", "CAJAS EN EXISTENCIA", "PRECIO"]);
    ws.addRow(["60x60", "", "Sin Precio", 4, 1.44, 2, ""]);
    ws.addRow(["", "", "Solo Piezas", 4, "", 3, 100]);
    ws.addRow(["", "", "Sin Formato Ni Precio", "", "", "", ""]);
    const [a, b, c] = (await leerExcel(await archivo(await wb.xlsx.writeBuffer() as ArrayBuffer)))[0].filas;
    for (const f of [a, b, c]) expect(f.errores).toEqual([]);
    expect(a.datos).toMatchObject({ presentacion: "piso", precio_m2: null });
    expect(a.avisos.join()).toMatch(/sin precio/);
    expect(b.datos).toMatchObject({ presentacion: "unidad", unidad: "CAJA", cantidad: "3" });
    expect(b.avisos.join()).toMatch(/M² X CAJA/);
    expect(c.datos).toMatchObject({ presentacion: "unidad", unidad: "PIEZA", precio: null });
  });

  it("filas sin descripción se cargan si traen SKU u otros datos", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("MarcaW");
    ws.addRow(["FORMATO", "SKU", "DESCRIPCIÓN", "PIEZAS X CAJA", "M² X CAJA", "PRECIO"]);
    ws.addRow(["60x60", "EJ-6060-001", "", 4, 1.44, 300]);
    ws.addRow(["", "", "", "", "", ""]);
    ws.mergeCells("A2:A3");
    const filas = (await leerExcel(await archivo(await wb.xlsx.writeBuffer() as ArrayBuffer)))[0].filas;
    expect(filas.length).toBe(1);   // la fila vacía (solo con formato combinado) no cuenta
    expect(filas[0].errores).toEqual([]);
    expect(filas[0].datos).toMatchObject({ nombre: "", sku: "EJ-6060-001", presentacion: "piso" });
  });

  it("columna IMAGEN: enlace de la foto, filas de solo foto y enlaces inválidos", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Pisos");
    ws.addRow(["MARCA", "FORMATO", "SKU", "DESCRIPCIÓN", "PIEZAS X CAJA", "M² X CAJA", "PRECIO", "IMAGEN"]);
    ws.addRow(["Marca Ejemplo", "60x60", "", "Piso Con Foto", 4, 1.44, 300, "https://ejemplo.test/foto.jpg"]);
    ws.addRow(["Marca Ejemplo", "60x60", "", "Piso Sin Foto", 4, 1.44, 300, ""]);
    ws.addRow(["", "", "", "Foto Mala", 4, 1.44, 300, "foto.jpg"]);
    const img = wb.addWorksheet("Imágenes");
    img.addRow(["SKU", "IMAGEN"]);
    img.addRow(["ej-6060-001", " https://ejemplo.test/otra.png "]);
    img.addRow(["EJ-6060-002", ""]);
    const [pisos, fotos] = await leerExcel(await archivo(await wb.xlsx.writeBuffer() as ArrayBuffer));
    expect(pisos.filas[0]).toMatchObject({ errores: [], datos: { presentacion: "piso", imagen: "https://ejemplo.test/foto.jpg" } });
    expect(pisos.filas[0].datos.soloImagen).toBeUndefined();
    expect(pisos.filas[1].datos.imagen).toBeNull();
    expect(pisos.filas[2].errores.join()).toMatch(/IMAGEN debe ser un enlace/);
    // Solo SKU e IMAGEN: únicamente la foto (sin nombre, precio ni avisos)
    expect(fotos.filas[0]).toMatchObject({ fila: 2, errores: [], avisos: [], datos: { fila: 2, sku: "ej-6060-001", imagen: "https://ejemplo.test/otra.png", soloImagen: true } });
    expect(fotos.filas[0].datos).toEqual({ fila: 2, sku: "ej-6060-001", imagen: "https://ejemplo.test/otra.png", soloImagen: true });
    // SKU sin imagen es una fila normal (actualiza el producto)
    expect(fotos.filas[1].datos.soloImagen).toBeUndefined();
  });

  it("la plantilla trae la columna IMAGEN", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await generarPlantilla()).arrayBuffer());
    expect((wb.getWorksheet("Productos")!.getRow(1).values as string[]).includes("IMAGEN")).toBe(true);
  });

  it("precios de piso desde m² y vista previa de SKU", () => {
    const p = preciosPiso("0.99", "11", "250")!;
    expect(p.caja.toString()).toBe("247.5");
    expect(p.pieza.toString()).toBe("22.5");
    expect(prefijoSku("Daltile", "Pisos", "18x50")).toBe("DAL-1850-###");
    expect(prefijoSku("Sin marca", "Adhesivos", "")).toBe("ADH-###");
  });

  it("la pieza se calcula con su área y los precios no se redondean a centavos", () => {
    // 1.5 m² / 7 piezas a $116.69: caja 175.035, pieza (0.214286 m²) 25.005
    const p = preciosPiso("1.5", "7", "116.69")!;
    expect(p.caja.toString()).toBe("175.035");
    expect(p.pieza.toString()).toBe("25.005");
    expect(areaFormato("60x60")!.toString()).toBe("0.36");
    expect(areaFormato("18 X 50 cm")!.toString()).toBe("0.09");
    expect(areaFormato("Mosaico")).toBeNull();
  });

  it("con medida en el formato, la pieza se calcula con su área real (0084)", () => {
    // 60.5x60.5 = 0.366025 m² a $484.20: pieza 177.229305; la caja sigue siendo m² por caja × precio
    const p = preciosPiso("1.83", "5", "484.2", "60.5x60.5")!;
    expect(p.pieza.toString()).toBe("177.229305");
    expect(p.caja.toString()).toBe("886.086");
    expect(p.deFormato).toBe(true);
    expect(p.deCaja.toString()).toBe("0.366");
    // Sin medida: como antes
    expect(preciosPiso("1.5", "7", "116.69", "Mosaico")!.deFormato).toBe(false);
    // 0085: piezas irregulares (34x50 = 0.17 m², pero 8 piezas cubren 1.2 m²): m² por caja ÷ piezas
    const irr = preciosPiso("1.2", "8", "100", "34x50")!;
    expect(irr.deFormato).toBe(false);
    expect(irr.pieza.toString()).toBe("15");
  });

  it("el SKU usa la medida redondeada", () => {
    expect(prefijoSku("Vitromex", "Pisos", "20.1x30.2")).toBe("VIT-2030-###");
    expect(prefijoSku("Daltile", "Pisos", "60.5x60.5")).toBe("DAL-6060-###");
    expect(prefijoSku("Daltile", "Pisos", "119.4x59.6")).toBe("DAL-12060-###");
    expect(prefijoSku("Daltile", "Pisos", "18x60.6")).toBe("DAL-1860-###");
    expect(prefijoSku("Cesantoni", "Pisos", "17.8x17.8")).toBe("CES-1818-###");
    expect(prefijoSku("Daltile", "Pisos", "60x120")).toBe("DAL-60120-###");
  });
});

import { ajustarCantidad, cantidadValida } from "@/lib/unidades";
describe("Cantidades en M2", () => {
  const p = { permite_fraccion: false, m2_por_caja: "1.08", piezas_por_caja: 12 };
  const m2 = { nombre: "M2", factor: "11.11111111" };
  it("ajusta hacia arriba a piezas completas", () => {
    expect(ajustarCantidad("10", m2, p)).toBe("10.08");
    expect(ajustarCantidad("10.08", m2, p)).toBe("10.08");
    expect(cantidadValida("10", false, m2.factor)).toBe(false);
    expect(cantidadValida("10.08", false, m2.factor)).toBe(true);
    expect(cantidadValida("3", false, "12")).toBe(true);
  });
});

import { nombreConCaja } from "@/lib/unidades";
describe("Nombre con m² por caja", () => {
  it("agrega los m² de la caja salvo que el nombre ya los traiga", () => {
    expect(nombreConCaja("30X60 Sandstone White", "1.26")).toBe("30X60 Sandstone White 1.26");
    expect(nombreConCaja("30X60 Sandstone White 1.26", "1.260000")).toBe("30X60 Sandstone White 1.26");
    expect(nombreConCaja("Adhesivo", null)).toBe("Adhesivo");
    expect(nombreConCaja("Sandstone White 2Da", "1.26", "30x60")).toBe("30X60 Sandstone White 2Da 1.26");
    expect(nombreConCaja("30X60 Sandstone White 2Da 1.26", "1.26", "30x60")).toBe("30X60 Sandstone White 2Da 1.26");
  });
});
