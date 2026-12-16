/**
 * Gastos de las sucursales: categorías como las lleva la contadora (gastos fijos y variables), su explicación,
 * el resumen por categoría (como su hoja: fijos, variables y total) y el libro de Excel.
 * En la BD la categoría es texto libre (retiros_caja.categoria); esta lista alimenta los selectores.
 */

/** Grupos y categorías, en el orden de la hoja de la contadora */
export const GRUPOS_GASTO = [
  {
    grupo: "Gastos fijos",
    categorias: ["Agua", "Aguinaldo", "Artículos de limpieza", "Combustible", "Electricidad", "Honorarios", "Impuestos", "Internet",
      "Periodos vacacionales", "Rentas", "Sueldos y salarios"],
  },
  {
    grupo: "Gastos variables",
    categorias: ["Equipo de cómputo", "Flete", "Gas", "Gastos de instalación", "Gastos generales", "Mantenimiento de vehículos",
      "Pago de material", "Papelería y útiles", "Telefonía"],
  },
] as const;

export const CATEGORIAS_GASTO: string[] = GRUPOS_GASTO.flatMap((g) => [...g.categorias]);

/** Cuándo usar cada categoría (las que pueden confundirse; texto de la contadora) */
export const AYUDA_GASTO: Record<string, string> = {
  "Gastos de instalación": "Reparación o remodelación de la sucursal o de algo dentro de ella.",
  "Pago de material": "Pago a proveedores en efectivo.",
  "Flete": "Transporte o descarga que se le paga a proveedores o choferes.",
  "Gastos generales": "Cualquier gasto que no entre en otra categoría (p. ej. comida del gato).",
};

/** Formas en que se puede pagar un gasto (un retiro siempre es efectivo). */
export const FORMAS_GASTO = ["efectivo", "transferencia", "tarjeta_debito", "tarjeta_credito"] as const;

export interface RenglonResumen { categoria: string; importe: number }
export interface ResumenGastos {
  grupos: { grupo: string; categorias: RenglonResumen[]; total: number }[];
  /** Categorías que no están en la lista (gastos anteriores o capturados con otro nombre) */
  otras: RenglonResumen[];
  total: number;
}

/** Totales por categoría como la hoja de la contadora: todas las categorías de cada grupo (aunque estén en cero) */
export function resumenGastos(filas: { categoria: string | null; importe: string | number }[]): ResumenGastos {
  const m = new Map<string, number>();
  for (const f of filas) { const c = f.categoria?.trim() || "Sin categoría"; m.set(c, (m.get(c) ?? 0) + Number(f.importe)); }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const grupos = GRUPOS_GASTO.map((g) => {
    const categorias = g.categorias.map((c) => ({ categoria: c as string, importe: r2(m.get(c) ?? 0) }));
    return { grupo: g.grupo as string, categorias, total: r2(categorias.reduce((s, x) => s + x.importe, 0)) };
  });
  const otras = [...m.entries()].filter(([c]) => !CATEGORIAS_GASTO.includes(c)).map(([categoria, v]) => ({ categoria, importe: r2(v) }))
    .sort((a, b) => b.importe - a.importe);
  const total = r2(grupos.reduce((s, g) => s + g.total, 0) + otras.reduce((s, x) => s + x.importe, 0));
  return { grupos, otras, total };
}

export interface GastoExcel {
  fecha: string; sucursal: string; categoria: string | null; concepto: string; proveedor: string | null; forma: string;
  importe: number | string; con_factura?: boolean; factura_folio?: string | null; registro: string; corte: string;
}

/** Libro de Excel: hoja «Resumen» (como la hoja de la contadora) y hoja «Gastos» con el detalle */
export async function libroGastos(filas: GastoExcel[], o: { periodo: string; sucursal: string; formas: Record<string, string> }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const MONEDA = '"$"#,##0.00';
  const rosa = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2C6DE" } } as const;
  const salmon = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4B183" } } as const;
  const borde = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } } as const;

  // Resumen
  const rs = wb.addWorksheet("Resumen");
  rs.columns = [{ width: 34 }, { width: 18 }];
  rs.addRow([`Gastos · ${o.sucursal}`]).font = { bold: true, size: 13 };
  rs.addRow([o.periodo]).font = { color: { argb: "FF666666" } };
  rs.addRow([]);
  const res = resumenGastos(filas);
  const bloque = (titulo: string, renglones: RenglonResumen[], total: number) => {
    const h = rs.addRow([titulo, "TOTAL"]);
    h.font = { bold: true }; h.alignment = { horizontal: "center" };
    h.eachCell((c) => { c.fill = rosa; c.border = borde; });
    for (const x of renglones) {
      const r = rs.addRow([x.categoria.toUpperCase(), x.importe]);
      r.getCell(2).numFmt = MONEDA;
      r.eachCell((c) => { c.border = borde; });
    }
    const t = rs.addRow([`Total ${titulo.toLowerCase()}`, total]);
    t.font = { bold: true }; t.getCell(2).numFmt = MONEDA;
    rs.addRow([]);
  };
  for (const g of res.grupos) bloque(g.grupo.toUpperCase(), g.categorias, g.total);
  if (res.otras.length) bloque("OTRAS CATEGORÍAS", res.otras, res.otras.reduce((s, x) => s + x.importe, 0));
  const tg = rs.addRow(["TOTAL DE GASTOS", res.total]);
  tg.font = { bold: true, size: 12 }; tg.getCell(2).numFmt = MONEDA;
  tg.eachCell((c) => { c.fill = salmon; c.border = borde; });

  // Detalle
  const ws = wb.addWorksheet("Gastos");
  ws.columns = [
    { header: "Fecha", key: "fecha", width: 18 }, { header: "Sucursal", key: "sucursal", width: 24 }, { header: "Grupo", key: "grupo", width: 16 },
    { header: "Categoría", key: "categoria", width: 24 }, { header: "Concepto", key: "concepto", width: 36 }, { header: "Proveedor / a quién", key: "proveedor", width: 24 },
    { header: "Forma de pago", key: "forma", width: 16 }, { header: "Importe", key: "importe", width: 14 }, { header: "Factura", key: "factura", width: 10 },
    { header: "Folio fiscal", key: "folio", width: 38 }, { header: "Registró", key: "registro", width: 22 }, { header: "Corte", key: "corte", width: 14 },
  ];
  const grupoDe = (c: string | null) => GRUPOS_GASTO.find((g) => (g.categorias as readonly string[]).includes(c ?? ""))?.grupo ?? "Otras";
  for (const f of filas) ws.addRow({
    fecha: f.fecha, sucursal: f.sucursal, grupo: grupoDe(f.categoria), categoria: f.categoria ?? "", concepto: f.concepto, proveedor: f.proveedor ?? "",
    forma: o.formas[f.forma] ?? f.forma, importe: Number(f.importe), factura: f.con_factura ? "Sí" : "No", folio: f.factura_folio ?? "",
    registro: f.registro, corte: f.corte,
  });
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).eachCell((c) => { c.fill = rosa; });
  ws.getColumn("importe").numFmt = MONEDA;
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const t = ws.addRow({ concepto: "Total", importe: filas.reduce((s, f) => s + Number(f.importe), 0) });
  t.font = { bold: true };
  return wb;
}
