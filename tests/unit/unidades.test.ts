import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { aBase, ajustarCantidad, medida, unidadesNecesarias, cantidadValida, equivalencia, calcularPartida } from "../../src/lib/unidades";

const caja = { id: "c", nombre: "CAJA", factor: "1.44", es_base: false };
const pieza = { id: "p", nombre: "PIEZA", factor: "0.023816", es_base: false };
const m2 = { id: "m", nombre: "M2", factor: "1", es_base: true };

const entero = { permite_fraccion: false };

describe("unidades", () => {
  it("10 m² con caja de 1.44 m² -> 7 cajas = 10.08 m²", () => {
    const r = unidadesNecesarias(10, caja, entero);
    expect(r.unidades.toString()).toBe("7");
    expect(r.base.toFixed(2)).toBe("10.08");
  });
  it("cantidad exacta no agrega una caja de más", () => {
    expect(unidadesNecesarias("4.32", caja, entero).unidades.toString()).toBe("3");
  });
  it("3 cajas + 2.5 m² + 4 piezas de 0.36 = 8.26 m² sin error de redondeo", () => {
    const total = aBase(3, "1.44").plus(aBase("2.5", 1)).plus(aBase(4, "0.36"));
    expect(total.toFixed(6)).toBe("8.260000");
  });
  it("42 piezas de 0.023816 m² = 1.000272 m² (por eso 6 decimales)", () => {
    expect(aBase(42, pieza.factor).toFixed(6)).toBe("1.000272");
  });
  it("solo unidades completas rechaza fracciones", () => {
    expect(cantidadValida("6.5", false)).toBe(false);
    expect(cantidadValida(7, false)).toBe(true);
    expect(cantidadValida("2.5", true)).toBe(true);
  });
  it("muestra la equivalencia en unidad base", () => {
    expect(equivalencia(3, caja, "M2")).toBe("3 CAJA = 4.32 M2");
    expect(equivalencia("2.5", m2, "M2")).toBe("2.5 M2");
  });
  it("calcula importes igual que la BD", () => {
    const r = calcularPartida(3, "360", 0, "0.16", 0, false);
    expect([r.subtotal, r.iva, r.total].map((x) => x.toFixed(2))).toEqual(["1080.00", "172.80", "1252.80"]);
    const inc = calcularPartida(1, "116", 0, "0.16", 0, true);
    expect([inc.subtotal, inc.iva, inc.total].map((x) => x.toFixed(2))).toEqual(["100.00", "16.00", "116.00"]);
  });
});

/** Piso como en el catálogo: unidad base PIEZA; factor de M2 = piezas por m² a 8 decimales. */
const piso = (m2_por_caja: string, piezas_por_caja: number) => {
  const p = { permite_fraccion: false, unidad_base: "PIEZA", m2_por_caja, piezas_por_caja };
  const uM2 = { nombre: "M2", factor: new Decimal(piezas_por_caja).div(m2_por_caja).toFixed(8), es_base: false };
  const uCaja = { nombre: "CAJA", factor: String(piezas_por_caja), es_base: false };
  const uPieza = { nombre: "PIEZA", factor: "1", es_base: true };
  const desdeM2 = (m2: Decimal.Value, u: typeof uM2) => unidadesNecesarias(new Decimal(m2).div(medida(p).porBase), u, p).unidades.toString();
  return { p, uM2, uCaja, uPieza, ajustar: (m2: string) => ajustarCantidad(m2, uM2, p),
    cajas: (m2: Decimal.Value) => desdeM2(m2, uCaja), piezas: (m2: Decimal.Value) => desdeM2(m2, uPieza) };
};
// m² por caja, piezas por caja
const CAJAS: [string, number][] = [["1.48", 8], ["1.44", 11], ["1.64", 15], ["1.62", 9], ["1.08", 12], ["1.44", 4], ["1.2", 8], ["1", 44], ["0.98", 48], ["1.5", 7], ["2.16", 3], ["1.9", 13]];

describe("redondeo de pisos", () => {
  it.each([
    ["1.48", 8, "0.93", "0.925"],                                                          // Brussel Gris: 5 piezas, no 6
    ["1.62", 9, "2", "2.16"], ["1.62", 9, "2.16", "2.16"], ["1.62", 9, "2.34", "2.34"],    // Arezzo Gris
    ["1.08", 12, "10", "10.08"],
  ])("caja de %s m² con %i piezas: %s -> %s", (m2, pz, teclea, da) => {
    expect(piso(m2, pz).ajustar(teclea)).toBe(da);
  });

  it("«desde M2» no suma una caja cuando los m² son exactos", () => {
    expect(piso("1.44", 11).cajas("10.08")).toBe("7");    // Dannes Cafe
    expect(piso("1.64", 15).cajas("3.28")).toBe("2");     // Fort Wood Dark Gray
    expect(piso("1.64", 15).cajas("3.30")).toBe("3");     // sí falta material
  });

  it("de 1 a 40 piezas, los m² a 2 decimales no suben ninguna pieza y la cantidad queda válida", () => {
    for (const [m2, pz] of CAJAS) {
      const x = piso(m2, pz), area = new Decimal(m2).div(pz);
      for (let n = 1; n <= 40; n++) {
        const tecleado = area.times(n).toFixed(2), a = x.ajustar(tecleado), caso = `${m2}/${pz} × ${n}`;
        expect(new Decimal(a).times(x.uM2.factor).round().toNumber(), caso).toBe(n);
        expect(cantidadValida(a, false, x.uM2.factor), caso).toBe(true);
        expect(x.piezas(tecleado), caso).toBe(String(n));
        expect(x.cajas(new Decimal(m2).times(n)), caso).toBe(String(n));
        expect(x.cajas(new Decimal(m2).times(n).toFixed(2)), caso).toBe(String(n));
      }
    }
  });

  it("manda lo que dice la caja aunque la medida de la pieza no cuadre (59x59 × 6 = 2.0886, la caja dice 2.11)", () => {
    const x = piso("2.11", 6);
    expect([x.cajas("2.11"), x.cajas("4.22"), x.cajas("21.1")]).toEqual(["1", "2", "10"]);
    expect([x.piezas("2.11"), x.piezas("4.22")]).toEqual(["6", "12"]);
    expect([x.ajustar("2.11"), x.ajustar("4.22")]).toEqual(["2.11", "4.22"]);
    expect(x.cajas("2.12")).toBe("2");
  });

  it("una cantidad mayor a cero da al menos 1 pieza o 1 caja", () => {
    const x = piso("1.48", 8);
    expect(x.ajustar("0.004")).toBe("0.185");
    expect(x.ajustar("0.00001")).toBe("0.185");
    expect([x.piezas("0.004"), x.cajas("0.004")]).toEqual(["1", "1"]);
    expect(x.cajas(0)).toBe("0");
  });

  it("calculadora del punto de venta: recibe piezas; en M2 da los m² de esas piezas", () => {
    const x = piso("1.48", 8);
    expect(unidadesNecesarias("16", x.uCaja, x.p).unidades.toString()).toBe("2");
    expect(unidadesNecesarias("17", x.uCaja, x.p).unidades.toString()).toBe("3");
    expect(unidadesNecesarias("5", x.uM2, x.p).unidades.toString()).toBe("0.925");
  });

  it("lo que no es piso no lleva margen de m², solo se ignora el residuo decimal", () => {
    const u = { nombre: "CAJA", factor: "3", es_base: false };
    expect(unidadesNecesarias("6.00000000001", u, entero).unidades.toString()).toBe("2");
    expect(unidadesNecesarias("6.005", u, entero).unidades.toString()).toBe("3");
    expect(ajustarCantidad("2.005", { nombre: "PIEZA", factor: "1" }, entero)).toBe("3");
    expect(ajustarCantidad("0.0001", { nombre: "PIEZA", factor: "1" }, entero)).toBe("1");
  });
});
