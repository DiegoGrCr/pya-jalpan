import { describe, it, expect } from "vitest";
import { FilaHoja, baseDe, capturaDeExcel, columnas, errorCaptura, m2De, partes, texto, tipoDe } from "../../src/lib/hojaBodega";

const base: FilaHoja = {
  producto_id: "x", sku: "X", nombre: "X", formato: null, presentacion: "unidad", unidad_base: "PIEZA", piezas_por_caja: null,
  m2_por_caja: null, kg_por_bulto: null, empaque: null, permite_fraccion: false, marca: null, categoria: null, imagen_url: null,
  activo: true, ubicacion: null, existencia: 0, apartado: 0, en_lista: true,
};
const piso: FilaHoja = { ...base, presentacion: "piso", piezas_por_caja: 8, m2_por_caja: "1.44", formato: "60x30" };
const kilo: FilaHoja = { ...base, unidad_base: "KG", kg_por_bulto: "20", empaque: "BOTE", permite_fraccion: true };

describe("hoja de bodega", () => {
  it("piso: cajas + piezas sueltas", () => {
    expect(tipoDe(piso)).toBe("piso");
    expect(columnas(piso)).toEqual(["Cajas", "Piezas"]);
    expect(partes(piso, 43)).toEqual([5, 3]);
    expect(baseDe(piso, "5", "3")).toBe(43);
    expect(baseDe(piso, "5", "")).toBe(40);
    expect(baseDe(piso, "", "")).toBe(0);
    expect(texto(piso, 43)).toBe("5 cj + 3 pz");
    expect(texto(piso, -10)).toBe("-1 cj + 2 pz");
    expect(texto(piso, 3)).toBe("3 pz");
    expect(texto(piso, 0)).toBe("0 cj");
    expect(m2De(piso, 43)).toBe(7.74);
    expect(errorCaptura(piso, baseDe(piso, "1.5", "0"))).toBe(null);     // 12 piezas
    expect(errorCaptura(piso, baseDe(piso, "0", "1.5"))).toBe("Solo piezas completas");
    expect(errorCaptura(piso, baseDe(piso, "abc", "0"))).toBe("Escribe solo números");
  });

  it("por kilo: envases + kilos sueltos; lo demás en su unidad", () => {
    expect(columnas(kilo)).toEqual(["Botes", "Kg"]);
    expect(partes(kilo, 47.5)).toEqual([2, 7.5]);
    expect(baseDe(kilo, "2", "7.5")).toBe(47.5);
    expect(texto(kilo, 47.5)).toBe("2 botes + 7.5 kg");
    expect(texto(kilo, 7.5)).toBe("7.5 kg");
    expect(columnas(base)).toEqual(["PIEZA", null]);
    expect(partes(base, 12)).toEqual([12, null]);
    expect(baseDe(base, "1,200", "")).toBe(1200);
    expect(errorCaptura(base, -1)).toBe("No puede quedar en negativo");
    expect(m2De(base, 5)).toBe(null);
  });

  it("toma la cantidad de las columnas del Excel según el producto", () => {
    expect(capturaDeExcel(piso, { cajas: "12", piezas_sueltas: "3" })).toEqual({ a: "12", b: "3" });
    expect(capturaDeExcel(piso, { sku: "X" })).toBe(null);
    expect(capturaDeExcel(kilo, { cantidad: "4", kg_sueltos: "10" })).toEqual({ a: "4", b: "10" });
    expect(capturaDeExcel(base, { cajas: "7" })).toEqual({ a: "7", b: "" });
  });
});
