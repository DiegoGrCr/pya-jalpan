/** Categorías de gasto de la contadora: resumen como su hoja (fijos, variables, total) y libro de Excel. */
import { describe, it, expect } from "vitest";
import { CATEGORIAS_GASTO, GRUPOS_GASTO, libroGastos, resumenGastos } from "@/lib/gastos";

describe("categorías de gasto", () => {
  it("dos grupos, sin repetir categorías", () => {
    expect(GRUPOS_GASTO.map((g) => g.grupo)).toEqual(["Gastos fijos", "Gastos variables"]);
    expect(new Set(CATEGORIAS_GASTO).size).toBe(CATEGORIAS_GASTO.length);
    expect(CATEGORIAS_GASTO).toHaveLength(20);
  });

  it("resumen: todas las categorías (en cero también), subtotales, otras y total", () => {
    const r = resumenGastos([
      { categoria: "Rentas", importe: "1000" }, { categoria: "Rentas", importe: 500.5 }, { categoria: "Flete", importe: "200" },
      { categoria: "Categoría vieja", importe: "50" }, { categoria: null, importe: "5" },
    ]);
    expect(r.grupos[0].categorias).toHaveLength(11);
    expect(r.grupos[0].categorias.find((c) => c.categoria === "Rentas")?.importe).toBe(1500.5);
    expect(r.grupos[0].categorias.find((c) => c.categoria === "Agua")?.importe).toBe(0);
    expect(r.grupos.map((g) => g.total)).toEqual([1500.5, 200]);
    expect(r.otras).toEqual([{ categoria: "Categoría vieja", importe: 50 }, { categoria: "Sin categoría", importe: 5 }]);
    expect(r.total).toBe(1755.5);
  });

  it("libro de Excel con resumen y detalle", async () => {
    const wb = await libroGastos([
      { fecha: "16/12/2026", sucursal: "EJ - Sucursal de ejemplo", categoria: "Flete", concepto: "Flete de ejemplo", proveedor: "Chofer de ejemplo",
        forma: "efectivo", importe: "200", con_factura: true, factura_folio: "ABC", registro: "Usuario", corte: "En curso" },
    ], { periodo: "Del 01/12/2026 al 16/12/2026", sucursal: "Todas las sucursales", formas: { efectivo: "Efectivo" } });
    const res = wb.getWorksheet("Resumen")!, det = wb.getWorksheet("Gastos")!;
    const valores = (ws: typeof res) => { const v: unknown[][] = []; ws.eachRow((r) => v.push((r.values as unknown[]).slice(1))); return v; };
    const rv = valores(res);
    expect(rv).toContainEqual(["GASTOS VARIABLES", "TOTAL"]);
    expect(rv).toContainEqual(["FLETE", 200]);
    expect(rv).toContainEqual(["TOTAL DE GASTOS", 200]);
    const dv = valores(det);
    expect(dv[1]).toEqual(["16/12/2026", "EJ - Sucursal de ejemplo", "Gastos variables", "Flete", "Flete de ejemplo", "Chofer de ejemplo", "Efectivo", 200, "Sí", "ABC", "Usuario", "En curso"]);
    expect(dv[2]).toContainEqual(200);
  });
});
