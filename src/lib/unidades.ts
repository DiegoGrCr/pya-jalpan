/**
 * Conversión de unidades de venta y cálculos de partida en el cliente.
 * Usa aritmética decimal exacta (decimal.js). El servidor (confirmar_venta) es la
 * fuente de verdad; esto replica sus reglas para mostrar totales y equivalencias.
 */
import Decimal from "decimal.js";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export interface UnidadVenta {
  id: string;
  nombre: string;      // 'CAJA', 'PIEZA', 'M2'
  factor: string;      // unidades base por unidad de venta, como texto numérico
  es_base: boolean;
  precio?: string | null;
}

export interface ProductoVenta {
  id: string;
  sku: string;
  nombre: string;
  unidad_base: string;
  permite_fraccion: boolean;
  iva_tasa: string;
  ieps_tasa: string;
  tipo: "producto" | "servicio";
  /** 0044: el nombre / el precio se escriben en la venta (conceptos genéricos como CVG, FLETE) */
  nombre_libre?: boolean;
  precio_libre?: boolean;
  /** Foto del producto (0046) */
  imagen_url?: string | null;
  unidades: UnidadVenta[];
  /** Pisos: inventario en piezas; se muestran m² con m2_por_caja / piezas_por_caja */
  presentacion?: "piso" | "unidad";
  m2_por_caja?: string | null;
  piezas_por_caja?: number | null;
  formato?: string | null;
}

/** Unidad en que se muestra la medida: pisos en m² (desde piezas), lo demás en su unidad base. */
export function medida(p: Pick<ProductoVenta, "unidad_base" | "m2_por_caja" | "piezas_por_caja">): { unidad: string; porBase: Decimal } {
  if (p.m2_por_caja && p.piezas_por_caja) return { unidad: "M2", porBase: new Decimal(p.m2_por_caja).div(p.piezas_por_caja) };
  return { unidad: p.unidad_base, porBase: new Decimal(1) };
}

const D = (v: Decimal.Value) => new Decimal(v);

/** Cantidad en unidad base, redondeada a 6 decimales como en la BD. */
export function aBase(cantidad: Decimal.Value, factor: Decimal.Value): Decimal {
  return D(cantidad).times(factor).toDecimalPlaces(6);
}

type Medidas = Pick<ProductoVenta, "permite_fraccion" | "m2_por_caja" | "piezas_por_caja">;

/** Margen antes de redondear hacia arriba en pisos: cubre los m² tecleados con 2 decimales. */
const MARGEN_M2 = "0.0051";

/** m² de una pieza si es piso (su unidad base es la pieza); null en lo demás. */
const areaPieza = (p: Medidas) => (p.m2_por_caja && p.piezas_por_caja ? D(p.m2_por_caja).div(p.piezas_por_caja) : null);

/** Redondea hacia arriba descontando el margen; una cantidad mayor a cero da al menos 1. */
const haciaArriba = (cantidad: Decimal, margen: Decimal.Value) =>
  cantidad.gt(0) ? Decimal.max(cantidad.minus(margen).ceil(), 1) : cantidad.ceil();

/**
 * Unidades de venta necesarias para cubrir una cantidad en unidad base (redondea hacia arriba).
 * En pisos la cantidad viene en piezas y el margen de m² se convierte a piezas; en lo demás solo
 * se descarta el residuo decimal de las divisiones.
 */
export function unidadesNecesarias(
  cantidadBase: Decimal.Value,
  unidad: Pick<UnidadVenta, "nombre" | "factor" | "es_base">,
  p: Medidas,
): { unidades: Decimal; base: Decimal } {
  const cantidad = D(cantidadBase);
  if (p.permite_fraccion && unidad.es_base) return { unidades: cantidad, base: cantidad.toDecimalPlaces(6) };
  const area = areaPieza(p);
  const margen = area ? D(MARGEN_M2).div(area) : D("0.000001");
  if (area && unidad.nombre === "M2") {   // los m² de un piso son los de sus piezas completas, no m² enteros
    const piezas = haciaArriba(cantidad, margen);
    return { unidades: piezas.times(area).toDecimalPlaces(6), base: piezas };
  }
  const unidades = haciaArriba(cantidad.div(unidad.factor), margen.div(unidad.factor));
  return { unidades, base: aBase(unidades, unidad.factor) };
}

/**
 * ¿La cantidad es válida? Si el producto no admite fracciones, la cantidad debe equivaler a
 * unidades base completas (p. ej. 10.08 M2 = 112 piezas), igual que public.cantidad_base_de.
 */
export function cantidadValida(cantidad: Decimal.Value, permiteFraccion: boolean, factor: Decimal.Value = 1): boolean {
  let c: Decimal;
  try { c = D(cantidad); } catch { return false; }
  if (!c.isFinite() || c.lte(0)) return false;
  if (permiteFraccion) return true;
  const b = c.times(factor);
  return b.minus(b.round()).abs().lte(0.0005);
}

/**
 * Ajusta una cantidad a unidades base completas, hacia arriba. Para M2 de pisos usa el área
 * exacta de la pieza: 10 M2 con piezas de 0.09 m² -> 10.08 (112 piezas). En pisos se descuenta el
 * margen de m²: 0.93 con piezas de 0.185 m² -> 0.925 (5 piezas).
 */
export function ajustarCantidad(cantidad: string, unidad: Pick<UnidadVenta, "nombre" | "factor">, p: Medidas): string {
  if (p.permite_fraccion) return cantidad;
  let c: Decimal;
  try { c = D(cantidad); } catch { return cantidad; }
  if (!c.isFinite() || c.lte(0)) return cantidad;
  const base = c.times(unidad.factor);
  if (base.round().gte(1) && cantidadValida(cantidad, false, unidad.factor)) return cantidad;
  const area = areaPieza(p);
  const piezas = haciaArriba(base, area ? D(MARGEN_M2).div(area) : 0.0005);
  const porUnidad = unidad.nombre === "M2" && area ? area : D(1).div(unidad.factor);
  return piezas.times(porUnidad).toDecimalPlaces(6).toString();
}

/** Formato de cantidad para pantalla: hasta `dec` decimales, sin ceros sobrantes. */
export function fmtCantidad(v: Decimal.Value, dec = 4): string {
  return D(v).toDecimalPlaces(dec).toNumber().toLocaleString("es-MX", { maximumFractionDigits: dec });
}

/** "3 CAJA = 4.32 M2" */
export function equivalencia(cantidad: Decimal.Value, unidad: UnidadVenta, unidadBase: string): string {
  if (unidad.es_base) return `${fmtCantidad(cantidad)} ${unidadBase}`;
  return `${fmtCantidad(cantidad)} ${unidad.nombre} = ${fmtCantidad(aBase(cantidad, unidad.factor))} ${unidadBase}`;
}

export interface ImportesPartida { subtotal: Decimal; ieps: Decimal; iva: Decimal; total: Decimal }

/** Igual que public.calcular_partida en la BD. */
export function calcularPartida(
  cantidad: Decimal.Value, precio: Decimal.Value, descuento: Decimal.Value,
  ivaTasa: Decimal.Value, iepsTasa: Decimal.Value, incluyeImpuestos: boolean,
): ImportesPartida {
  const bruto = D(cantidad).times(precio).toDecimalPlaces(2).minus(descuento || 0);
  if (bruto.lt(0)) throw new Error("El descuento no puede ser mayor al importe");
  if (incluyeImpuestos) {
    const total = bruto;
    const subtotal = bruto.div(D(1).plus(iepsTasa).times(D(1).plus(ivaTasa))).toDecimalPlaces(2);
    const ieps = subtotal.times(iepsTasa).toDecimalPlaces(2);
    return { subtotal, ieps, iva: total.minus(subtotal).minus(ieps), total };
  }
  const subtotal = bruto;
  const ieps = subtotal.times(iepsTasa).toDecimalPlaces(2);
  const iva = subtotal.plus(ieps).times(ivaTasa).toDecimalPlaces(2);
  return { subtotal, ieps, iva, total: subtotal.plus(ieps).plus(iva) };
}

export const mxn = (v: Decimal.Value) =>
  D(v).toNumber().toLocaleString("es-MX", { style: "currency", currency: "MXN" });

/** Precio unitario: como da, hasta 6 decimales (mínimo 2). $25.005, $175.035 */
export const mxnPrecio = (v: Decimal.Value) =>
  D(v).toNumber().toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2, maximumFractionDigits: 6 });

/**
 * Nombre como en las notas: formato + nombre + m² que trae la caja ("30X60 Sandstone White 2Da 1.26").
 * No repite el formato ni los m² si el nombre ya los trae.
 */
export function nombreConCaja(nombre: string, m2PorCaja?: string | number | null, formato?: string | null): string {
  let n = nombre;
  const f = (formato ?? "").trim();
  if (f && !n.toLowerCase().replace(/\s+/g, "").includes(f.toLowerCase().replace(/\s+/g, ""))) n = `${f.toUpperCase()} ${n}`;
  if (!m2PorCaja || !(Number(m2PorCaja) > 0)) return n;
  const m2 = fmtCantidad(m2PorCaja, 4).replace(/,/g, "");
  return n.split(/\s+/).includes(m2) ? n : `${n} ${m2}`;
}

/** Importe con separador de miles y 2 decimales, sin signo: 12,345.60 */
export const fmtImporte = (v: Decimal.Value) =>
  D(v).toNumber().toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Precio unitario con separador de miles, como da (2 a 6 decimales): 1,234.5675 */
export const fmtPrecio = (v: Decimal.Value) =>
  D(v).toNumber().toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

/** Días para pagar una nota por cobrar cuando el cliente no tiene plazo propio (igual que plazo_por_cobrar() en la base, 0090). */
export const PLAZO_POR_COBRAR = 90;

/** Tipo de venta como se muestra al capturar. «Por cobrar» es método de pago PPD (parcialidades o diferido). */
export const TIPO_VENTA: Record<"contado" | "abono" | "credito", { corto: string; largo: string }> = {
  contado: { corto: "PUE", largo: "De contado · PUE" },
  abono:   { corto: "PPD", largo: "Por cobrar (paga después o en abonos)" },
  // Ya no se vende a crédito (solo contado o por cobrar); queda para mostrar ventas anteriores
  credito: { corto: "Crédito", largo: "Crédito (ventas anteriores)" },
};
export const tipoVentaDe = (tipo: string, conAbono?: boolean | null) =>
  TIPO_VENTA[tipo === "credito" ? "credito" : conAbono ? "abono" : "contado"];
