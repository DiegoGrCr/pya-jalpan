/**
 * Hoja de bodega (0086): cómo se captura la existencia de cada producto en la hoja.
 *  - Piso: cajas + piezas sueltas (existencia en piezas).
 *  - Por kilo: envases (bultos, botes…) + kilos sueltos (existencia en kilos).
 *  - Lo demás: cantidad en su unidad.
 */
export interface FilaHoja {
  producto_id: string; sku: string; nombre: string; formato: string | null; presentacion: string; unidad_base: string;
  piezas_por_caja: number | null; m2_por_caja: number | string | null; kg_por_bulto: number | string | null; empaque: string | null;
  permite_fraccion: boolean; marca: string | null; categoria: string | null; imagen_url: string | null; activo: boolean;
  ubicacion: string | null; existencia: number | string; apartado: number | string; en_lista: boolean;
}
export type Tipo = "piso" | "kilo" | "unidad";

const num = (v: number | string | null | undefined) => Number(v ?? 0);
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export function tipoDe(f: Pick<FilaHoja, "presentacion" | "piezas_por_caja" | "kg_por_bulto">): Tipo {
  if (f.kg_por_bulto && num(f.kg_por_bulto) > 0) return "kilo";
  if (f.presentacion === "piso" && f.piezas_por_caja) return "piso";
  return "unidad";
}

/** Cuánto trae el envase: piezas por caja o kilos por envase */
const porEnvase = (f: FilaHoja) => (tipoDe(f) === "piso" ? num(f.piezas_por_caja) : num(f.kg_por_bulto));

/** Nombres de las dos columnas de captura */
export function columnas(f: FilaHoja): [string, string | null] {
  const t = tipoDe(f);
  if (t === "piso") return ["Cajas", "Piezas"];
  if (t === "kilo") return [cap((f.empaque || "BULTO").toLowerCase()) + "s", "Kg"];
  return [f.unidad_base, null];
}
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Existencia (unidad base) partida en lo que se captura: [cajas, piezas] · [envases, kg] · [cantidad] */
export function partes(f: FilaHoja, base: number): [number, number | null] {
  const t = tipoDe(f);
  if (t === "unidad") return [r6(base), null];
  const e = porEnvase(f), neg = base < 0, a = Math.abs(base);
  const enteros = Math.trunc(a / e + 1e-9);
  const resto = t === "kilo" ? Math.round((a - enteros * e) * 1000) / 1000 : r6(a - enteros * e);
  return neg ? [-enteros, resto ? -resto : 0] : [enteros, resto];
}

const leer = (t: string) => { const x = t.replace(/[,\s]/g, ""); return x === "" ? 0 : Number(x); };

/** Lo capturado en unidad base; null si algo no es número */
export function baseDe(f: FilaHoja, a: string, b: string): number | null {
  const x = leer(a), y = leer(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return tipoDe(f) === "unidad" ? r6(x) : r6(x * porEnvase(f) + y);
}

/** Por qué no se puede guardar lo capturado (null = está bien) */
export function errorCaptura(f: FilaHoja, base: number | null): string | null {
  if (base === null) return "Escribe solo números";
  if (base < 0) return "No puede quedar en negativo";
  if (!f.permite_fraccion && !Number.isInteger(base)) return tipoDe(f) === "piso" ? "Solo piezas completas" : "Solo cantidades enteras";
  return null;
}

/** "5 cj + 3 pz" · "2 bultos + 7.5 kg" · "12 PIEZA" */
export function texto(f: FilaHoja, base: number): string {
  const [a, b] = partes(f, base), t = tipoDe(f);
  const n = (x: number) => x.toLocaleString("es-MX", { maximumFractionDigits: 3 });
  if (t === "piso") return a === 0 && b ? `${n(b)} pz` : `${n(a)} cj${b ? ` + ${n(Math.abs(b))} pz` : ""}`;
  if (t === "kilo") {
    if (a === 0 && b) return `${n(b)} kg`;
    const env = (f.empaque || "BULTO").toLowerCase(); return `${n(a)} ${env}${Math.abs(a) === 1 ? "" : "s"}${b ? ` + ${n(Math.abs(b))} kg` : ""}`;
  }
  return `${n(a)} ${f.unidad_base}`;
}

/** m² que hay (pisos) */
export const m2De = (f: FilaHoja, base: number): number | null =>
  tipoDe(f) === "piso" && num(f.m2_por_caja) > 0 ? Math.round(base * num(f.m2_por_caja) / num(f.piezas_por_caja) * 100) / 100 : null;

/**
 * Cantidad de una fila de Excel (celdas por columna reconocida: cajas, piezas_sueltas, cantidad, kg_sueltos).
 * null = la fila no trae cantidad (solo pone el producto en la hoja).
 */
export function capturaDeExcel(f: FilaHoja, c: Record<string, string>): { a: string; b: string } | null {
  const v = (k: string) => (c[k] ?? "").trim();
  const t = tipoDe(f);
  if (t === "piso") {
    if (!v("cajas") && !v("piezas_sueltas") && !v("cantidad")) return null;
    return { a: v("cajas") || v("cantidad"), b: v("piezas_sueltas") };
  }
  if (t === "kilo") {
    if (!v("cantidad") && !v("cajas") && !v("kg_sueltos")) return null;
    return { a: v("cantidad") || v("cajas"), b: v("kg_sueltos") };
  }
  if (!v("cantidad") && !v("cajas")) return null;
  return { a: v("cantidad") || v("cajas"), b: "" };
}
