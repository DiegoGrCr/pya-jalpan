/** Cuadre del corte (datos ficticios). */
import { describe, it, expect } from "vitest";
import { cuadreEfectivo, montoCuadre, totalesVentas, estatusCorte, htmlCorte, type Resumen, type VentaCorte } from "@/lib/corteCaja";

const v = (x: Partial<VentaCorte>): VentaCorte => ({ id: crypto.randomUUID(), serie: "AR", folio: 1, fecha: "2026-11-10T18:00:00Z", tipo: "contado",
  estado: "confirmada", cliente: "Público en General", total: 100, saldo: 0, anterior: false, pagos: {}, ...x });

const r: Resumen = {
  desde: "2026-11-09T06:00:00Z", hasta: "2026-11-15T23:00:00Z",
  entradas: [{ concepto: "Ventas y pagos", forma: "efectivo", importe: 1000 }, { concepto: "Ventas y pagos", forma: "tarjeta_debito", importe: 500 }],
  salidas: [{ concepto: "Devoluciones de ventas", forma: "efectivo", importe: 50 }],
  retiros: [{ id: "r1", fecha: "2026-11-12T18:00:00Z", importe: 600, concepto: "Depósito", usuario: null }],
  gastos: [{ id: "g1", fecha: "2026-11-12T18:00:00Z", importe: 30, concepto: "Agua", categoria: "Otros", forma: "efectivo", proveedor: null, usuario: null },
           { id: "g2", fecha: "2026-11-12T18:00:00Z", importe: 200, concepto: "Luz", categoria: "Luz y agua", forma: "transferencia", proveedor: null, usuario: null }],
  retirado: 600, gastado: 230, gastado_efectivo: 30, neto: 1220,
  total_general: 1450, efectivo_esperado: 1000 - 50 - 600 - 30, por_forma: { efectivo: 950, tarjeta_debito: 500 },
  ventas: [
    v({ folio: 3, total: 1000, pagos: { efectivo: 1000 } }),
    v({ folio: 2, total: 800, saldo: 300, pagos: { tarjeta_debito: 500 } }),
    v({ folio: 1, estado: "cancelada", total: 400 }),
  ],
};

describe("corte de caja", () => {
  it("el cuadre suma al efectivo esperado y termina en lo contado", () => {
    const l = cuadreEfectivo(r, 300);
    const signo = (x: (typeof l)[number]) => (x.signo === "+" ? 1 : x.signo === "−" ? -1 : 0);
    const esperado = l.find((x) => x.texto === "Efectivo esperado en caja")!;
    expect(l.slice(0, l.indexOf(esperado)).reduce((s, x) => s + signo(x) * x.importe, 0)).toBe(esperado.importe);
    expect(l.find((x) => x.signo === "±")!.importe).toBe(300 - 320);
    expect(l.at(-1)).toMatchObject({ texto: "En caja (contado)", importe: 300 });
    expect(l.some((x) => x.texto === "Luz")).toBe(false);   // por transferencia no sale de la caja
  });
  it("totales de ventas excluyen canceladas", () => {
    const t = totalesVentas(r.ventas!);
    expect(t).toMatchObject({ efectivo: 1000, tarjeta: 500, total: 1800, porCobrar: 300, num: 2, canceladas: 1 });
    expect(r.ventas!.map(estatusCorte)).toEqual(["Pagada", "Por cobrar", "Cancelada"]);
    expect(htmlCorte(r, { titulo: "Corte", sucursal: "PV - Ejemplo" })).toContain("Cuadre de efectivo");
  });
});

describe("retiros en el cuadre", () => {
  it("llevan la fecha en que se hicieron y el folio del recibo", async () => {
    const { cuadreEfectivo } = await import("@/lib/corteCaja");
    const l = cuadreEfectivo({ desde: "", hasta: "", entradas: [], salidas: [], retirado: 500, total_general: 0, efectivo_esperado: -500, por_forma: {},
      retiros: [{ id: "r", fecha: "2026-12-08T18:00:00Z", importe: 500, concepto: "Retiro de caja", usuario: null, serie: "SUCR", folio: 3 }] });
    expect(l[0].detalle).toMatch(/^Retiro · 08 dic\.? 2026 · Recibo 3$/);
  });
});

describe("efectivo inicial en el cuadre", () => {
  it("va primero y dice de dónde salió", () => {
    const l = cuadreEfectivo({ desde: "", hasta: "", entradas: [], salidas: [], retiros: [], retirado: 0, total_general: 0, efectivo_esperado: 2000, por_forma: {},
      efectivo_inicial: 2000, inicial_automatico: true });
    expect(l[0]).toMatchObject({ signo: "+", texto: "Efectivo inicial en caja", importe: 2000, detalle: "Lo contado en el corte anterior" });
  });
});

describe("ingreso de efectivo (cambio) en el cuadre", () => {
  it("suma, con quién lo trajo, y el cuadre sigue cerrando", () => {
    const ri: Resumen = { ...r, ingresos: [{ id: "i1", fecha: "2026-11-13T18:00:00Z", importe: 400, concepto: "Cambio en monedas", usuario: null, recibi_de: "Encargado" }],
      ingresado: 400, efectivo_esperado: r.efectivo_esperado + 400 };
    const l = cuadreEfectivo(ri);
    const i = l.find((x) => x.texto === "Cambio en monedas")!;
    expect(i).toMatchObject({ signo: "+", importe: 400 });
    expect(i.detalle).toContain("lo trajo Encargado");
    const signo = (x: (typeof l)[number]) => (x.signo === "+" ? 1 : x.signo === "−" ? -1 : 0);
    const esperado = l.find((x) => x.texto === "Efectivo esperado en caja")!;
    expect(l.slice(0, l.indexOf(esperado)).reduce((s, x) => s + signo(x) * x.importe, 0)).toBe(esperado.importe);
  });
});

describe("efectivo esperado negativo", () => {
  it("se ve con su signo en pantalla y en la hoja impresa", () => {
    const rn: Resumen = { ...r, retiros: [{ ...r.retiros[0], importe: 1500 }], retirado: 1500, efectivo_esperado: 1000 - 50 - 1500 - 30 };
    const l = cuadreEfectivo(rn, 0);
    expect(montoCuadre(l.find((x) => x.texto === "Efectivo esperado en caja")!)).toBe("−$580.00");
    expect(montoCuadre(l.find((x) => x.texto === "Depósito")!)).toBe("$1,500.00");   // su signo va en la otra columna
    expect(htmlCorte(rn, { titulo: "Corte", sucursal: "PV - Ejemplo" })).toContain("−$580.00");
  });
});
