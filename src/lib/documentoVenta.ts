/**
 * Documento de una venta guardada (remisión): carga los datos y genera el PDF (carta o ticket).
 * El PDF se arma en el navegador con jsPDF, sin enviar datos a servicios externos.
 * Hoja carta: logotipo y nombre comercial, franja de colores, cliente y entrega, productos, importe con letra,
 * forma de pago, notas y totales; condiciones en tres columnas, revisión y firma del cliente; marcas en el pie.
 */
import { supabase } from "@/lib/supabase/client";
import { decorarPagina, lineaTemporada, temporadaDe, type Caja, type Temporada } from "@/lib/temporadas";
import { fmtCantidad, mxn, nombreConCaja } from "@/lib/unidades";
import { fechaCorta, importeConLetra } from "@/lib/letras";
import { nombrePropio, repartirColumnas, seccionesCondiciones, telefonoBonito, unidadBonita } from "@/lib/condiciones";

export const FORMAS_PAGO: Record<string, string> = {
  efectivo: "Efectivo", transferencia: "Transferencia", tarjeta_debito: "Tarjeta de débito",
  tarjeta_credito: "Tarjeta de crédito", anticipo: "Anticipo de apartado", saldo_favor: "Saldo a favor",
};

export interface PartidaDoc {
  renglon: number; sku: string; nombre: string; unidad: string; unidad_base: string; factor: string;
  cantidad: string; cantidad_base: string; cantidad_entregada: string; precio_unitario: string; descuento: string; total: string;
  iva_tasa: string; ieps_tasa: string; vendida_sin_existencia: boolean;
  /** Pisos (inventario en piezas): m² por pieza para mostrar la equivalencia en m² */
  m2_por_pieza?: number | null;
  m2_por_caja?: string | null;
  formato?: string | null;
  /** Comentario del renglón (migración 0020) */
  comentario?: string | null;
  /** Almacén (bodega) de donde sale el renglón (0028) */
  almacen?: string | null;
}
export interface PagoDoc { id?: string; forma: string; importe: string; referencia: string | null; fecha?: string }
export interface EmpresaDoc {
  razon_social: string | null; nombre_emisor: string | null; rfc: string | null; telefono: string | null; logos: string[];
  condiciones_venta: string | null; remision_titulo: string; remision_firma: boolean; remision_desglosa_iva: boolean;
  /** Adornos de temporada en remisión y cotización (0045); activado por omisión */
  decoracion_temporada: boolean;
  /** Formato carta (0081): nombre grande del encabezado y su logotipo; los de `logos` van al pie */
  nombre_comercial?: string | null; logo_principal?: string | null;
}
/** Envío de la Agenda ligado a la venta: llena «Entrega», «Domicilio» y «Chofer» en la hoja */
export interface EnvioDoc { fecha: string | null; hora: string | null; destino: string | null; direccion: string | null; chofer: string | null; telefono: string | null; estado: string }
export interface VentaDoc {
  id: string; serie: string; folio: number; fecha: string; tipo: "contado" | "credito"; estado: "confirmada" | "cancelada";
  subtotal: string; descuento: string; ieps: string; iva: string; total: string; pagado: string; saldo: string; cambio: string;
  vencimiento: string | null; comentarios: string | null; motivo_cancelacion: string | null; factura_uuid: string | null;
  orden_compra?: string | null;
  /** Cotización: se imprime con su título, vigencia y sin pagos ni firma de recibido */
  esCotizacion?: boolean; vigencia?: string | null;
  /** Nombre de quien capturó la venta (0022) */
  capturo?: string | null;
  sucursal: { codigo: string; nombre: string; cp_expedicion: string | null; direccion: string | null; telefono: string | null; lugar_expedicion: string | null };
  almacen: string;
  cliente: { nombre: string; razon_social: string | null; rfc: string | null; correo_facturas: string | null; telefono: string | null; es_publico_general: boolean; direccion?: string | null };
  empresa: EmpresaDoc;
  envio?: EnvioDoc | null;
  partidas: PartidaDoc[]; pagos: PagoDoc[];
  /** Forzar una temporada (vista previa); sin definir = la de la fecha si está activada */
  temporada?: Temporada | null;
}

export const EMPRESA_VACIA: EmpresaDoc = {
  razon_social: null, nombre_emisor: null, rfc: null, telefono: null, logos: [], condiciones_venta: null,
  remision_titulo: "Remisión", remision_firma: true, remision_desglosa_iva: false, decoracion_temporada: true,
};

export const folioDe = (v: Pick<VentaDoc, "serie" | "folio">) => `${v.serie} ${v.folio}`;   // "AR 14"
/**
 * Nombre de archivo de la nota, como en las notas anteriores:
 * "Remision_<RFC empresa>_<serie+folio>_<RFC cliente>" (p. ej. Remision_XAXX010101000_AR14_XAXX010101000).
 * Las partes que falten se omiten; solo letras, números y guion bajo.
 */
export const archivoDe = (v: Pick<VentaDoc, "serie" | "folio"> & { empresa?: { rfc: string | null }; cliente?: { rfc: string | null }; esCotizacion?: boolean }) =>
  v.esCotizacion ? `Cotizacion-${v.serie}${v.folio}`.replace(/[^A-Za-z0-9-]/g, "") :
  ["Remision", v.empresa?.rfc, `${v.serie}${v.folio}`, v.cliente?.rfc]
    .filter((x): x is string => !!x && !!String(x).trim())
    .map((x) => String(x).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9&-]/g, ""))
    .join("_");
export const tituloDe = (v: VentaDoc) => `${v.esCotizacion ? "Cotización" : v.empresa.remision_titulo || "Remisión"} ${folioDe(v)}`;
export const emisorDe = (v: VentaDoc) => v.empresa.nombre_emisor || v.empresa.razon_social || v.sucursal.nombre;
export const fechaMx = (iso: string) =>
  new Date(iso).toLocaleString("es-MX", { timeZone: "America/Mexico_City", dateStyle: "short", timeStyle: "short" });
export const pendienteEntrega = (v: VentaDoc) => v.partidas.some((p) => Number(p.cantidad_entregada) < Number(p.cantidad));

interface FilaVenta extends Omit<VentaDoc, "sucursal" | "almacen" | "cliente" | "empresa" | "partidas" | "pagos"> {
  sucursales: VentaDoc["sucursal"]; almacenes: { nombre: string }; clientes: VentaDoc["cliente"];
  venta_partidas: (Omit<PartidaDoc, "sku" | "nombre" | "unidad" | "unidad_base"> & { unidad_nombre: string; productos: { sku: string; nombre: string; unidad_base: string; m2_por_caja?: string | null; piezas_por_caja?: number | null; formato?: string | null } })[];
  venta_pagos: PagoDoc[];
}

const PROD = "sku, nombre, unidad_base, m2_por_caja, piezas_por_caja, formato", PROD_BASICO = "sku, nombre, unidad_base";
const consultaVenta = (sucursal: string, prod = PROD) => `id, serie, folio, fecha, tipo, estado, subtotal, descuento, ieps, iva, total, pagado, saldo, cambio,
  vencimiento, comentarios, motivo_cancelacion, factura_uuid,
  sucursales(${sucursal}), almacenes(nombre),
  clientes(nombre, razon_social, rfc, correo_facturas, telefono, es_publico_general, direccion),
  venta_partidas(renglon, unidad_nombre, factor, cantidad, cantidad_base, cantidad_entregada, precio_unitario, descuento, total,
    iva_tasa, ieps_tasa, vendida_sin_existencia, productos(${prod})),
  venta_pagos(id, forma, importe, referencia, fecha)`;

/** Columna inexistente (falta aplicar una migración): Postgres 42703 / PostgREST PGRST204. */
const faltaColumna = (err: { code?: string; message?: string } | null) =>
  !!err && (err.code === "42703" || err.code === "PGRST204" || /does not exist|could not find/i.test(err.message ?? ""));

const COLS_EMPRESA = "razon_social, nombre_emisor, rfc, telefono, condiciones_venta, remision_titulo, remision_firma, remision_desglosa_iva";

/** Datos de la empresa para documentos. Tolera que falten las migraciones 0010/0011 (usa lo que haya). */
export async function cargarEmpresa(): Promise<EmpresaDoc> {
  const sb = supabase();
  for (const cols of [`${COLS_EMPRESA}, logos`, `${COLS_EMPRESA}, logo`, "razon_social, rfc"]) {
    const { data, error } = await sb.from("empresa").select(cols).maybeSingle();
    if (faltaColumna(error)) continue;
    if (error) throw error;
    const d = (data ?? {}) as Partial<EmpresaDoc> & { logo?: string | null };
    const logos = Array.isArray(d.logos) ? d.logos : d.logo ? [d.logo] : [];
    const { logo: _anterior, ...resto } = d; void _anterior;
    // Decoración de temporada (0045): consulta aparte; si falta la migración queda activada
    const dt = await sb.from("empresa").select("decoracion_temporada").maybeSingle();
    const decoracion_temporada = dt.error ? true : (dt.data as { decoracion_temporada?: boolean } | null)?.decoracion_temporada !== false;
    // Nombre comercial y logotipo del encabezado (0081); si falta la migración quedan vacíos
    const fc = await sb.from("empresa").select("nombre_comercial, logo_principal").maybeSingle();
    const formato = fc.error ? {} : (fc.data ?? {}) as Pick<EmpresaDoc, "nombre_comercial" | "logo_principal">;
    return { ...EMPRESA_VACIA, ...resto, logos, decoracion_temporada, ...formato };
  }
  return EMPRESA_VACIA;
}

/** Nombres de usuarios por id (función nombres_usuarios, 0022). Si falta la migración, devuelve vacío. */
export async function nombresUsuarios(ids: string[]): Promise<Record<string, string>> {
  const unicos = [...new Set(ids.filter(Boolean))];
  if (!unicos.length) return {};
  const { data, error } = await supabase().rpc("nombres_usuarios", { p_ids: unicos });
  if (error) return {};
  return Object.fromEntries(((data ?? []) as { user_id: string; nombre: string }[]).map((x) => [x.user_id, x.nombre]));
}

/** Nombre escrito por renglón en conceptos genéricos (0044); vacío si falta la migración */
async function descripcionesDe(tabla: "venta_partidas" | "cotizacion_partidas", col: "venta_id" | "cotizacion_id", id: string): Promise<Record<number, string>> {
  const { data, error } = await supabase().from(tabla).select("renglon, descripcion").eq(col, id);
  if (error || !data) return {};
  return Object.fromEntries((data as { renglon: number; descripcion: string | null }[]).filter((x) => x.descripcion).map((x) => [x.renglon, x.descripcion!]));
}

export async function cargarVenta(id: string): Promise<VentaDoc | null> {
  const sb = supabase();
  const [primera, empresa] = await Promise.all([
    sb.from("ventas").select(consultaVenta("codigo, nombre, cp_expedicion, direccion, telefono, lugar_expedicion")).eq("id", id).maybeSingle(),
    cargarEmpresa(),
  ]);
  let v = primera;
  // Compatibilidad: si aún no se aplican las migraciones 0015 / 0010, se usan solo las columnas anteriores
  if (faltaColumna(v.error)) v = await sb.from("ventas").select(consultaVenta("codigo, nombre, cp_expedicion, direccion, telefono, lugar_expedicion", PROD_BASICO)).eq("id", id).maybeSingle();
  if (faltaColumna(v.error)) v = await sb.from("ventas").select(consultaVenta("codigo, nombre, cp_expedicion, direccion", PROD_BASICO)).eq("id", id).maybeSingle();
  if (v.error) throw v.error;
  if (!v.data) return null;
  const f = v.data as unknown as FilaVenta;
  const { sucursales, almacenes, clientes, venta_partidas, venta_pagos, ...resto } = f;
  // Orden de compra y comentarios por renglón (0020); si falta la migración se omiten
  const extra = await sb.from("ventas").select("orden_compra, vendedor_id, venta_partidas(renglon, comentario)").eq("id", id).maybeSingle();
  const ext = extra.error ? null : extra.data as { orden_compra: string | null; vendedor_id: string | null; venta_partidas: { renglon: number; comentario: string | null }[] } | null;
  const capturo = ext?.vendedor_id ? (await nombresUsuarios([ext.vendedor_id]))[ext.vendedor_id] ?? null : null;
  const desc = await descripcionesDe("venta_partidas", "venta_id", id);
  const comentarioDe = (r: number) => ext?.venta_partidas.find((x) => x.renglon === r)?.comentario ?? null;
  // Almacén de cada renglón (0028); si falta la migración, todos salen del almacén de la venta
  const alm = await sb.from("venta_partidas").select("renglon, almacenes(nombre)").eq("venta_id", id);
  const almacenDe = (r: number) => alm.error ? null
    : ((alm.data ?? []) as unknown as { renglon: number; almacenes: { nombre: string } | null }[]).find((x) => x.renglon === r)?.almacenes?.nombre
      ?? almacenes?.nombre ?? null;   // renglones anteriores a 0028: el almacén de la venta
  // Envío de la Agenda (0059/0067): el vigente más reciente
  const env = await sb.from("envio_ventas").select("envios(fecha, hora, destino, direccion, chofer, telefono, estado)").eq("venta_id", id);
  const envio = env.error ? null : ((env.data ?? []) as unknown as { envios: EnvioDoc | null }[]).map((x) => x.envios)
    .filter((e): e is EnvioDoc => !!e && e.estado !== "cancelado").sort((a, b) => (b.fecha ?? "9999").localeCompare(a.fecha ?? "9999"))[0] ?? null;
  return {
    ...resto, orden_compra: ext?.orden_compra ?? null, capturo, sucursal: sucursales, almacen: almacenes?.nombre ?? "", cliente: clientes,
    empresa, envio,
    partidas: [...venta_partidas].sort((a, b) => a.renglon - b.renglon).map(({ productos, unidad_nombre, ...p }) => ({
      ...p, sku: productos.sku, nombre: desc[p.renglon] ?? productos.nombre, unidad_base: productos.unidad_base, unidad: unidad_nombre,
      m2_por_pieza: productos.m2_por_caja && productos.piezas_por_caja ? Number(productos.m2_por_caja) / productos.piezas_por_caja : null,
      m2_por_caja: productos.m2_por_caja ?? null,
      formato: productos.formato ?? null,
      comentario: comentarioDe(p.renglon),
      almacen: almacenDe(p.renglon),
    })),
    pagos: venta_pagos,
  };
}

/** Texto corto para compartir por WhatsApp o correo. */
export function resumenTexto(v: VentaDoc): string {
  const lineas = v.partidas.map((p) => `• ${fmtCantidad(p.cantidad, 2)} ${p.unidad} ${p.nombre} — ${mxn(Number(p.cantidad) * Number(p.precio_unitario))}`);
  return [
    emisorDe(v),
    `${tituloDe(v)} · ${fechaMx(v.fecha)}`,
    ...lineas,
    `Total: ${mxn(v.total)}`,
    v.tipo === "credito" && Number(v.saldo) > 0 ? `Saldo pendiente: ${mxn(v.saldo)}${v.vencimiento ? ` (vence ${fechaCorta(v.vencimiento)})` : ""}` : "",
  ].filter(Boolean).join("\n");
}

// ---------------------------------------------------------------------------
// Importes que se imprimen
// ---------------------------------------------------------------------------
/** Renglones y totales tal como se muestran. Sin desglose: precios con IVA y el renglón «I.V.A. · Incluido». */
export function importesImpresos(v: VentaDoc) {
  const desglosa = v.empresa.remision_desglosa_iva;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const filas = v.partidas.map((p) => {
    const divisor = desglosa ? (1 + Number(p.ieps_tasa)) * (1 + Number(p.iva_tasa)) : 1;
    const precio = Number(p.precio_unitario) / divisor;
    // Sin desglose el importe es el cobrado: cantidad × precio redondeado a centavos (igual que la BD)
    const importe = desglosa ? Number(p.cantidad) * precio : r2(Number(p.cantidad) * precio);
    return { p, precio, importe, tasa: desglosa ? Number(p.iva_tasa) : 0 };
  });
  const subtotal = r2(filas.reduce((s, f) => s + f.importe, 0));
  const total = Number(v.total);
  const iva = desglosa ? Number(v.iva) : 0, ieps = desglosa ? Number(v.ieps) : 0;
  const descuento = r2(subtotal + iva + ieps - total);
  const tasas = [...new Set(filas.map((f) => f.tasa))];
  return { filas, subtotal, descuento: Math.abs(descuento) < 0.005 ? 0 : descuento, iva, ieps, total,
    ivaIncluido: !desglosa,
    etiquetaIva: desglosa && tasas.length === 1 ? `I.V.A. ${Math.round(tasas[0] * 100)}%` : "I.V.A." };
}

/** Genera el PDF. formato "carta" = hoja tamaño carta; "ticket80"/"ticket58" = rollo térmico. */
export async function generarPdf(v: VentaDoc, formato: "carta" | "ticket80" | "ticket58" = "carta"): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const { autoTable } = await import("jspdf-autotable");
  return formato === "carta" ? pdfCarta(new jsPDF({ unit: "mm", format: "letter" }), v, autoTable) : pdfTicket(jsPDF, v, formato === "ticket58" ? 58 : 80);
}

type Doc = import("jspdf").jsPDF;
type AutoTable = typeof import("jspdf-autotable").autoTable;
type RGB = [number, number, number];
const n2 = (x: string | number) => Number(x).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pesos = (x: string | number) => `$${n2(x)}`;

// ---------------------------------------------------------------------------
// Hoja carta (formato de la empresa): logotipo y nombre comercial, franja de colores, cliente y entrega con
// líneas para llenar, productos, importe con letra, forma de pago, notas y totales; condiciones en tres
// columnas, revisión y firma del cliente abajo; pie con logotipos de marcas y número de página.
// ---------------------------------------------------------------------------
const NEGRO: RGB = [17, 17, 17], OSCURO: RGB = [45, 45, 45], MEDIO: RGB = [88, 88, 88], CLARO: RGB = [200, 200, 200];
const FRANJA: RGB[] = [[214, 32, 91], [236, 100, 86], [245, 200, 115], [64, 166, 152], [24, 134, 185]];
const PT = 25.4 / 72;   // mm por punto tipográfico
/** Cantidad: entera sin decimales; con fracción, de 2 a 4 decimales (21.60, 45.1757) */
const cantidadCarta = (x: string | number) => {
  const n = Math.round(Number(x) * 10000) / 10000;
  return Number.isInteger(n) ? n.toLocaleString("es-MX") : n.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
};
/** «VEINTE PESOS 00/100 M.N.» → «Veinte pesos 00/100 M.N.» */
const letraOracion = (s: string) => { const l = s.toLowerCase().replace(/m\.n\.?/g, "M.N."); return l.charAt(0).toUpperCase() + l.slice(1); };
/** Precio unitario: 2 decimales, hasta 4 si los trae (p. ej. sin IVA desglosado) */
const precioCarta = (x: number) => `$${x.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

/** Texto con partes en negritas que se acomoda en renglones. Devuelve la línea base del último renglón. */
function textoRico(doc: Doc, partes: { t: string; b?: boolean }[], x: number, y: number, ancho: number, tam: number, lh: number, color: RGB, dibujar = true): number {
  let cx = x, cy = y;
  for (const { t, b } of partes) {
    doc.setFont("helvetica", b ? "bold" : "normal").setFontSize(tam).setTextColor(...color);
    for (const w of t.split(/(\s+)/)) {
      if (!w) continue;
      const espacio = /^\s+$/.test(w), ww = doc.getTextWidth(espacio ? " " : w);
      if (!espacio && cx > x && cx + ww > x + ancho) { cx = x; cy += lh; }
      if (espacio) { if (cx > x) cx += ww; continue; }
      if (dibujar) doc.text(w, cx, cy);
      cx += ww;
    }
  }
  return cy;
}

/** Logotipo del encabezado dentro de un alto dado (los anchos, hasta 2.5 veces el alto). Devuelve dónde quedó. */
function logoEncabezado(doc: Doc, src: string | null | undefined, x: number, y: number, alto: number): Caja | null {
  if (!src) return null;
  try {
    const prop = doc.getImageProperties(src);
    const k = Math.min(alto / prop.height, (alto * 2.5) / prop.width), w = prop.width * k, h = prop.height * k;
    doc.addImage(src, prop.fileType, x, y + (alto - h) / 2, w, h, undefined, "FAST");
    return { x, y: y + (alto - h) / 2, w, h };
  } catch { return null; }   // imagen inválida: se omite
}

/** Logotipos de marcas en el pie, centrados en [x0, x1]. */
function logosPie(doc: Doc, logos: string[], x0: number, x1: number, yc: number, alto: number) {
  const items = logos.slice(0, 6).map((src) => {
    try { const p = doc.getImageProperties(src); const k = Math.min(alto / p.height, 26 / p.width); return { src, p, w: p.width * k, h: p.height * k }; } catch { return null; }
  }).filter((x): x is NonNullable<typeof x> => !!x);
  if (!items.length) return;
  const sep = 6;
  let total = items.reduce((s, i) => s + i.w, 0) + sep * (items.length - 1);
  const f = Math.min(1, (x1 - x0) / total);
  total *= f;
  let x = (x0 + x1) / 2 - total / 2;
  for (const i of items) {
    doc.addImage(i.src, i.p.fileType, x, yc - (i.h * f) / 2, i.w * f, i.h * f, undefined, "FAST");
    x += (i.w + sep) * f;
  }
}

function pdfCarta(doc: Doc, v: VentaDoc, autoTable: AutoTable): Blob {
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 12.7, D = W - M;
  const PIE = H - 15.9;   // línea del pie
  const imp = importesImpresos(v);
  const fuente = (estilo: "normal" | "bold", tam: number, color: RGB) => doc.setFont("helvetica", estilo).setFontSize(tam).setTextColor(...color);
  const linea = (x0: number, y0: number, x1: number, y1: number, color: RGB, grosor: number) => doc.setDrawColor(...color).setLineWidth(grosor).line(x0, y0, x1, y1);
  const esRemision = !v.esCotizacion;

  // ---------- Encabezado ----------
  const comercial = v.empresa.nombre_comercial?.trim();
  const emisor = nombrePropio(emisorDe(v));
  const tel = telefonoBonito(v.sucursal.telefono || v.empresa.telefono);
  const izq = [
    [comercial ? emisor : "", v.empresa.rfc ? `RFC ${v.empresa.rfc}` : ""].filter(Boolean).join(" · "),
    [tel ? `Tel. ${tel}` : "", `Sucursal ${v.sucursal.codigo} - ${v.sucursal.nombre}`].filter(Boolean).join(" · "),
    v.sucursal.direccion ? `${v.sucursal.direccion}${v.sucursal.cp_expedicion ? `, C.P. ${v.sucursal.cp_expedicion}` : ""}` : "",
  ].filter(Boolean);
  const der = [
    `Creación ${fechaCorta(v.fecha)} · ${v.esCotizacion ? "Vigencia" : "Vence"} ${fechaCorta((v.esCotizacion ? v.vigencia : v.vencimiento) ?? v.fecha)}`,
    `Almacén ${v.almacen}`,
    ...(v.tipo === "credito" ? ["Venta a crédito"] : []),
    ...(v.orden_compra ? [`Orden de compra ${v.orden_compra}`] : []),
  ];
  fuente("bold", 15, NEGRO);
  const titulo = tituloDe(v);
  let anchoDer = doc.getTextWidth(titulo);
  fuente("normal", 9, MEDIO);
  for (const l of der) anchoDer = Math.max(anchoDer, doc.getTextWidth(l));
  // derecha: título del documento y fechas
  fuente("bold", 15, NEGRO).text(titulo, D, 15, { align: "right" });
  fuente("normal", 9, MEDIO);
  der.forEach((l, i) => doc.text(l, D, 19.1 + i * 4, { align: "right" }));
  // izquierda: logotipo, nombre comercial, emisor y sucursal
  const cajaLogo = logoEncabezado(doc, v.empresa.logo_principal, M, 9.7, 15.3), wLogo = cajaLogo?.w ?? 0;
  const xT = wLogo ? M + wLogo + 3.3 : M, anchoIzq = D - anchoDer - 6 - xT;
  let tam = 15;
  fuente("bold", tam, NEGRO);
  const nombreArriba = comercial || emisor;
  while (tam > 10 && doc.getTextWidth(nombreArriba) > anchoIzq) fuente("bold", (tam -= 0.5), NEGRO);
  doc.text(doc.splitTextToSize(nombreArriba, anchoIzq)[0] as string, xT, 15);
  fuente("normal", 9, MEDIO);
  const izqL = izq.flatMap((l) => doc.splitTextToSize(l, anchoIzq) as string[]);
  izqL.forEach((l, i) => doc.text(l, xT, 19.1 + i * 4));
  // franja: mitad negra y cinco colores
  const yF = Math.max(28.8, 19.1 + (Math.max(izqL.length, der.length) - 1) * 4 + 5.7);
  const temporada = v.temporada !== undefined ? v.temporada : v.empresa.decoracion_temporada ? temporadaDe() : null;
  if (temporada) lineaTemporada(doc, temporada, M, D, yF);   // en temporada, la línea de colores cambia por la de la temporada
  else {
    const mitad = (D - M) / 2;
    doc.setFillColor(...NEGRO).rect(M, yF, mitad, 1.1, "F");
    FRANJA.forEach((c, i) => doc.setFillColor(...c).rect(M + mitad + (i * mitad) / 5, yF, mitad / 5 + 0.05, 1.1, "F"));
  }

  // ---------- Cliente y entrega (líneas para llenar a mano si no hay dato) ----------
  const campo = (etq: string, xEtq: number, xL0: number, xL1: number, yy: number, valor?: string | null) => {
    fuente("normal", 9, OSCURO).text(etq, xEtq, yy);
    linea(xL0, yy + 0.9, xL1, yy + 0.9, [140, 140, 140], 0.25);
    if (valor) fuente("normal", 9, NEGRO).text(doc.splitTextToSize(valor, xL1 - xL0 - 1.5)[0] as string, xL0 + 1, yy);
  };
  let y = yF + 1.1 + 8.2;
  const xTel = 95.1;
  fuente("normal", 9, OSCURO).text("Cliente", M, y);
  let x = M + doc.getTextWidth("Cliente") + 2.2;
  const rfc = v.cliente.rfc ? ` · RFC ${v.cliente.rfc}` : "";
  const anchoRfc = doc.getTextWidth(rfc);
  let tamC = 9;
  const nombreCli = v.cliente.razon_social || v.cliente.nombre;
  fuente("bold", tamC, NEGRO);
  while (tamC > 7.5 && doc.getTextWidth(nombreCli) > xTel - 3 - x - anchoRfc) fuente("bold", (tamC -= 0.5), NEGRO);
  const nombreCorto = doc.getTextWidth(nombreCli) > xTel - 3 - x - anchoRfc
    ? `${(doc.splitTextToSize(nombreCli, xTel - 6 - x - anchoRfc)[0] as string).trim()}…` : nombreCli;
  doc.text(nombreCorto, x, y);
  x += doc.getTextWidth(nombreCorto);
  fuente("normal", 9, OSCURO).text(rfc, x, y);
  const envio = v.envio ?? null;
  const telCli = v.cliente.telefono || envio?.telefono;
  campo("Tel.", xTel, 101.4, esRemision ? 146.8 : D, y, telCli ? telefonoBonito(telCli) : null);
  if (esRemision) {
    campo("Entrega", 151.3, 163.4, D, y, envio?.fecha ? `${fechaCorta(envio.fecha)}${envio.hora ? ` ${envio.hora}` : ""}` : null);
    y += 6.2;
    const domicilio = [envio?.direccion, envio?.destino && envio.destino !== "Por definir" ? envio.destino : null].filter(Boolean).join(", ") || v.cliente.direccion;
    campo("Domicilio", M, 26.9, 145.8, y, domicilio);
    campo("Chofer", 150, 161, D, y, envio?.chofer);
  }
  y += 4.9;

  // ---------- Productos ----------
  const COLS = [23.5, 17, 16.5, 82.5, 26.5, 24.5];   // Cód., Cant., Unidad, Descripción, Precio, Importe (190.5 mm)
  const PAD = { top: 1.4, bottom: 1.4, left: 2.1, right: 2.3 };
  const anchoDesc = COLS[3] - PAD.left - PAD.right;
  const TN = 9.5, TS = 7.5, LH = 1.15;
  fuente("normal", TN, NEGRO);
  const anchoCod = Math.max(...imp.filas.map(({ p }) => doc.getTextWidth(p.sku)), 1);
  const tamCod = Math.max(7.5, Math.min(TN, (TN * (COLS[0] - PAD.left - 1.2)) / anchoCod));
  const desc = imp.filas.map(({ p }) => {
    // m² que trae la caja separado con « · » (como en el ejemplo), si el nombre no lo trae ya
    const base = nombreConCaja(p.nombre, null, p.formato), conCaja = p.m2_por_pieza ? nombreConCaja(p.nombre, p.m2_por_caja, p.formato) : base;
    const nombre = conCaja !== base && conCaja.startsWith(`${base} `) ? `${base} · ${conCaja.slice(base.length + 1)}` : conCaja;
    const sub = [
      ...(p.comentario ? [p.comentario] : []),
      ...(!p.m2_por_pieza && p.unidad !== p.unidad_base ? [`= ${fmtCantidad(p.cantidad_base, 4)} ${unidadBonita(p.unidad_base)}`] : []),
      ...(p.almacen ? [`Sale de: ${p.almacen}`] : []),
    ].join(" · ");
    fuente("bold", TN, NEGRO);
    const ln = doc.splitTextToSize(nombre, anchoDesc) as string[];
    fuente("normal", TS, MEDIO);
    const ls = sub ? doc.splitTextToSize(sub, anchoDesc) as string[] : [];
    return { ln, ls, alto: ln.length * TN * PT * LH + ls.length * TS * PT * LH };
  });
  autoTable(doc, {
    startY: y, margin: { left: M, right: M, top: 12.7, bottom: H - PIE + 3 },
    head: [["Cód.", "Cant.", "Unidad", "Descripción", "Precio unitario", "Importe"]],
    body: imp.filas.map(({ p, precio, importe }) => [p.sku, cantidadCarta(p.cantidad), unidadBonita(p.unidad), "", precioCarta(precio), pesos(importe)]),
    theme: "plain", rowPageBreak: "avoid",
    styles: { font: "helvetica", fontSize: TN, textColor: NEGRO, cellPadding: PAD, valign: "middle" },
    headStyles: { fillColor: NEGRO, textColor: 255, fontStyle: "bold", fontSize: 9, cellPadding: { ...PAD, top: 1.8, bottom: 1.8 } },
    columnStyles: {
      0: { cellWidth: COLS[0], fontSize: tamCod, cellPadding: { ...PAD, right: 1.2 } }, 1: { cellWidth: COLS[1], halign: "right" }, 2: { cellWidth: COLS[2] },
      3: { cellWidth: COLS[3] }, 4: { cellWidth: COLS[4], halign: "right" }, 5: { cellWidth: COLS[5], halign: "right" },
    },
    didParseCell: (d) => {
      if (d.section === "head" && [1, 4, 5].includes(d.column.index)) d.cell.styles.halign = "right";
      if (d.section === "body" && d.column.index === 3) {
        d.cell.text = [];
        d.cell.styles.minCellHeight = desc[d.row.index].alto + PAD.top + PAD.bottom;
      }
    },
    didDrawCell: (d) => {
      if (d.section !== "body") return;
      if (d.column.index === 3) {
        const r = desc[d.row.index];
        let yy = d.cell.y + (d.cell.height - r.alto) / 2;
        fuente("bold", TN, NEGRO);
        for (const l of r.ln) { yy += TN * PT * LH; doc.text(l, d.cell.x + PAD.left, yy - TN * PT * 0.3); }
        fuente("normal", TS, MEDIO);
        for (const l of r.ls) { yy += TS * PT * LH; doc.text(l, d.cell.x + PAD.left, yy - TS * PT * 0.3); }
      }
      linea(d.cell.x, d.cell.y + d.cell.height, d.cell.x + d.cell.width, d.cell.y + d.cell.height, CLARO, 0.3);
    },
  });
  y = (doc as Doc & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  // ---------- Medidas de lo de abajo (condiciones, revisión y firma): se acomoda al final de la hoja ----------
  const secciones = seccionesCondiciones(v.empresa.condiciones_venta);
  const conFirma = esRemision && v.empresa.remision_firma;
  const hayAbajo = secciones.length > 0 || conFirma;
  const CT = 8, CP = 7.5, CLH = 3.26, GAP = 6, anchoCol = (D - M - 2 * GAP) / 3;
  // bloques: secciones completas si hay 3 o más; si no, párrafos (el título va con su primer párrafo)
  type Bloque = { titulo: string | null; parrafos: string[] };
  const bloques: Bloque[] = secciones.length >= 3 ? secciones
    : secciones.flatMap((s) => (s.parrafos.length ? s.parrafos : [""]).map((p, i) => ({ titulo: i === 0 ? s.titulo : null, parrafos: p ? [p] : [] })));
  const altoBloq = (b: Bloque, x0: number, y0: number, dibujar: boolean, primeroCol: boolean): number => {
    let yy = y0;
    if (b.titulo) {
      if (!primeroCol) yy += 2.3;
      if (dibujar) fuente("bold", CT, OSCURO).text(b.titulo, x0, yy);
      yy += 4.06;
    }
    fuente("normal", CP, MEDIO);
    b.parrafos.forEach((p, i) => {
      const ls = doc.splitTextToSize(p, anchoCol) as string[];
      if (i > 0 || (!b.titulo && !primeroCol)) yy += 0.8;
      ls.forEach((l) => { if (dibujar) doc.text(l, x0, yy); yy += CLH; });
    });
    return yy - y0;
  };
  const grupos = repartirColumnas(bloques.map((b, i) => altoBloq(b, 0, 0, false, i === 0) + (b.titulo ? 2.3 : 0.8)), 3);
  const altoCols = grupos.length ? Math.max(...grupos.map((g) => g.reduce((s, i, k) => s + altoBloq(bloques[i], 0, 0, false, k === 0), 0))) - CLH : 0;
  const altoFirma = conFirma ? 8.2 + 4.9 + 10.5 + 3.8 : 0;
  const altoAbajo = hayAbajo ? 4.4 + altoCols + altoFirma : 0;
  const limite = PIE - 5.1;
  /** Hasta dónde pueden llegar las notas y los totales para que lo de abajo quepa en la misma hoja */
  const tope = hayAbajo ? limite - altoAbajo - 4.3 : PIE - 3;

  // ---------- Importe con letra, forma de pago, notas | totales ----------
  const xTot = 142.4, xVal = D - 2.3, anchoIzqB = 136 - M;
  const pagos = v.pagos.filter((p) => Number(p.importe) > 0);
  const rico: { t: string; b?: boolean }[] = [];
  if (pagos.length) rico.push({ t: "Forma de pago: " }, { t: pagos.map((p) => `${FORMAS_PAGO[p.forma] ?? p.forma} ${pesos(p.importe)}`).join(", "), b: true });
  else if (v.tipo === "credito") rico.push({ t: "Venta a crédito" });
  if (!v.esCotizacion && Number(v.saldo) > 0) rico.push({ t: `${rico.length ? " · " : ""}Saldo pendiente: ` }, { t: pesos(v.saldo), b: true });
  if (Number(v.cambio) > 0) rico.push({ t: " · Cambio: " }, { t: pesos(v.cambio), b: true });
  fuente("normal", 9, OSCURO);
  const letra = doc.splitTextToSize(letraOracion(importeConLetra(v.total)), anchoIzqB) as string[];
  const notas = v.comentarios ? (fuente("normal", 9, NEGRO), doc.splitTextToSize(v.comentarios, anchoIzqB - 5.4) as string[]) : [];
  const conNotas = esRemision || notas.length > 0;
  // la remisión deja espacio para escribir a mano; se encoge si así cabe todo en la hoja
  const altoNotasMin = conNotas ? Math.max(esRemision ? 12 : 0, 8.2 + notas.length * 4.06 + 1.5) : 0;
  let altoNotas = conNotas ? Math.max(esRemision ? 24.8 : 0, altoNotasMin) : 0;
  const finRico = (y0: number) => rico.length ? textoRico(doc, rico, M, y0, anchoIzqB, 9, 4.8, OSCURO, false) : y0 - 4.8;
  const altoBloque = Math.max((finRico(7.1 + (letra.length - 1) * 4.8 + 4.8) - 7.1) + (conNotas ? 3.1 + altoNotas : 0), 20) + 7.1;
  if (y + altoBloque > PIE - 3) { doc.addPage(); y = 12.7; }
  let yl = y + 7.1;
  fuente("normal", 9, OSCURO);
  letra.forEach((l, i) => doc.text(l, M, yl + i * 4.8));
  yl += (letra.length - 1) * 4.8;
  if (rico.length) yl = textoRico(doc, rico, M, yl + 4.8, anchoIzqB, 9, 4.8, OSCURO);
  let finIzq = yl;
  if (conNotas) {
    const yN = yl + 3.1;
    if (yN + altoNotas > tope && yN + altoNotasMin <= tope) altoNotas = tope - yN;
    doc.setDrawColor(120).setLineWidth(0.3).rect(M, yN, anchoIzqB, altoNotas);
    fuente("bold", 9, NEGRO).text("Notas", M + 2.7, yN + 4.2);
    fuente("normal", 9, NEGRO);
    notas.forEach((l, i) => doc.text(l, M + 2.7, yN + 8.2 + i * 4.06));
    finIzq = yN + altoNotas;
  }
  const tot: [string, string][] = [["Subtotal", pesos(imp.subtotal)], ["Descuento", pesos(imp.descuento)]];
  if (imp.ieps) tot.push(["I.E.P.S.", pesos(imp.ieps)]);
  tot.push([imp.etiquetaIva, imp.ivaIncluido ? "Incluido" : pesos(imp.iva)]);
  let yt = y + 7.1;
  fuente("normal", 9, OSCURO);
  tot.forEach(([k, val], i) => { doc.text(k, xTot, yt + i * 3.9); doc.text(val, xVal, yt + i * 3.9, { align: "right" }); });
  yt += (tot.length - 1) * 3.9 + 1.8;
  linea(xTot, yt, xVal, yt, NEGRO, 0.55);
  yt += 5.6;
  fuente("bold", 10, NEGRO).text("Total", xTot, yt);
  fuente("bold", 14, NEGRO).text(pesos(imp.total), xVal, yt, { align: "right" });
  y = Math.max(finIzq, yt + 2);

  // ---------- Condiciones, revisión y firma (abajo de la hoja) ----------
  if (hayAbajo) {
    if (y + 4.3 + altoAbajo > limite) { doc.addPage(); y = 12.7; }
    const ySep = Math.max(y + 4.3, limite - altoAbajo);
    linea(M, ySep, D, ySep, CLARO, 0.3);
    const y0 = ySep + 4.4;
    grupos.forEach((g, c) => {
      let yy = y0;
      g.forEach((i, k) => { yy += altoBloq(bloques[i], M + c * (anchoCol + GAP), yy, true, k === 0); });
    });
    if (conFirma) {
      let yf = y0 + altoCols + 8.2;
      fuente("bold", 8.5, OSCURO).text("Antes de firmar, revise:", M, yf);
      let xc = M + doc.getTextWidth("Antes de firmar, revise:") + 4.5;
      fuente("normal", 8.5, MEDIO);
      for (const t of ["Cantidad de cajas", "Mismo tono y calibre", "Sin roturas ni faltantes"]) {
        doc.setDrawColor(...MEDIO).setLineWidth(0.25).rect(xc, yf - 2.3, 2.4, 2.4);
        doc.text(t, xc + 3.6, yf);
        xc += 3.6 + doc.getTextWidth(t) + 4.6;
      }
      yf += 4.9;
      fuente("normal", 8.5, MEDIO).text(`Recibí el material amparado por esta ${(v.empresa.remision_titulo || "Remisión").toLowerCase()} a mi entera satisfacción y acepto las condiciones descritas.`, M, yf);
      yf += 10.5;
      linea(W / 2 - 47.6, yf, W / 2 + 47.6, yf, NEGRO, 0.35);
      fuente("normal", 9.5, OSCURO).text("Nombre y firma del cliente", W / 2, yf + 3.8, { align: "center" });
    }
  }

  // ---------- Pie, adornos de temporada y sello de cancelada en cada página ----------
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i);
    if (temporada) decorarPagina(doc, temporada, { W, H, logo: i === 1 ? cajaLogo : null, saludo: v.estado !== "cancelada" });
    linea(M, PIE, D, PIE, CLARO, 0.3);
    fuente("normal", 8.5, MEDIO).text("Este documento no es un comprobante fiscal.", M, PIE + 5.5);
    doc.text(`Página ${i} de ${paginas}`, D, PIE + 5.5, { align: "right" });
    logosPie(doc, v.empresa.logos, 80, 180, PIE + 4.8, 5.3);
    if (v.estado === "cancelada") {
      // Sello semitransparente para que el contenido siga legible
      const GState = doc.GState as unknown as new (o: { opacity: number }) => unknown;
      doc.saveGraphicsState();
      doc.setGState(new GState({ opacity: 0.25 }));
      doc.setTextColor(220, 40, 40).setFont("helvetica", "bold").setFontSize(60)
        .text("CANCELADA", W / 2, H / 2, { align: "center", angle: 30 });
      doc.restoreGraphicsState();
      doc.setTextColor(200, 30, 30).setFont("helvetica", "bold").setFontSize(8.5)
        .text(`CANCELADA${v.motivo_cancelacion ? ` · Motivo: ${v.motivo_cancelacion}` : ""}`, W / 2, H - 4.5, { align: "center" });
    }
  }
  return doc.output("blob");
}

function pdfTicket(JsPDF: typeof import("jspdf").jsPDF, v: VentaDoc, ancho: 58 | 80): Blob {
  const M = 3, W = ancho, util = W - 2 * M, fs = ancho === 58 ? 7 : 8;
  const imp = importesImpresos(v);
  const render = (doc: Doc) => {
    let y = 5;
    const centro = (t: string, bold = false, size = fs) => {
      doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size);
      for (const l of doc.splitTextToSize(t, util)) { doc.text(l, W / 2, y, { align: "center" }); y += size * 0.42; }
    };
    const fila = (izq: string, der: string, bold = false) => {
      doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(fs);
      const ls = doc.splitTextToSize(izq, util - 20) as string[];
      ls.forEach((l, i) => doc.text(l, M, y + i * fs * 0.42));
      doc.text(der, W - M, y, { align: "right" }); y += ls.length * fs * 0.42;
    };
    const raya = () => { doc.setLineDashPattern([0.6, 0.6], 0).line(M, y - 1, W - M, y - 1); y += 1.5; };
    centro(emisorDe(v), true, fs + 1);
    if (v.empresa.rfc) centro(`RFC: ${v.empresa.rfc}`);
    if (v.sucursal.direccion) centro(v.sucursal.direccion);
    if (v.sucursal.telefono || v.empresa.telefono) centro(`Tel.: ${v.sucursal.telefono || v.empresa.telefono}`);
    centro(`Sucursal: ${v.sucursal.codigo} - ${v.sucursal.nombre}`);
    y += 1; centro(tituloDe(v), true); centro(fechaMx(v.fecha));
    centro(`Cliente: ${v.cliente.razon_social || v.cliente.nombre}`);
    if (v.estado === "cancelada") centro("*** CANCELADA ***", true, fs + 2);
    y += 1; raya();
    for (const f of imp.filas) {
      fila(`${f.p.sku} ${nombreConCaja(f.p.nombre, f.p.m2_por_caja, f.p.formato)}`, "");
      if (f.p.comentario) fila(`  ${f.p.comentario}`, "");
      if (f.p.almacen) fila(`  Sale de: ${f.p.almacen}`, "");
      fila(`  ${fmtCantidad(f.p.cantidad, 4)} ${f.p.unidad} x ${n2(f.precio)}`, n2(f.importe));
    }
    raya();
    fila("Subtotal", n2(imp.subtotal));
    if (imp.descuento) fila("Descuento", `-${n2(imp.descuento)}`);
    if (imp.ieps) fila("I.E.P.S.", n2(imp.ieps));
    fila(imp.etiquetaIva, imp.ivaIncluido ? "Incluido" : n2(imp.iva));
    fila("TOTAL", n2(imp.total), true);
    for (const p of v.pagos) fila(FORMAS_PAGO[p.forma] ?? p.forma, n2(p.importe));
    if (v.esCotizacion && v.vigencia) centro(`Vigencia: ${fechaCorta(v.vigencia)}`);
    if (Number(v.cambio)) fila("Cambio", n2(v.cambio), true);
    if (v.tipo === "credito") fila("Saldo a crédito", n2(v.saldo), true);
    y += 1; centro(importeConLetra(v.total), false, fs - 1);
    if (v.comentarios) { y += 1; centro(v.comentarios); }
    y += 2; centro(v.esCotizacion ? "Precios sujetos a cambio después de la vigencia" : "Gracias por su compra"); centro("Este ticket no es un comprobante fiscal.", false, fs - 1);
    return y + 4;
  };
  const alto = render(new JsPDF({ unit: "mm", orientation: "portrait", format: [W, 1000] }));
  // Alto mayor que el ancho: si no, jsPDF voltea la hoja y se recortan los importes
  const doc = new JsPDF({ unit: "mm", orientation: "portrait", format: [W, Math.max(alto, W + 20)] });
  render(doc);
  return doc.output("blob");
}


// ---------------------------------------------------------------------------
// Cotizaciones: mismo documento que la remisión (encabezado, productos y totales)
// ---------------------------------------------------------------------------
export interface CotizacionDoc extends VentaDoc { estadoCotizacion: "borrador" | "enviada" | "convertida" | "cancelada"; ventaId: string | null }

/** Carga una cotización con la forma de VentaDoc para reutilizar el PDF, el ticket y la imagen. */
export async function cargarCotizacion(id: string): Promise<CotizacionDoc | null> {
  const sb = supabase();
  const [r, empresa] = await Promise.all([
    sb.from("cotizaciones").select(`id, serie, folio, fecha, vigencia, estado, subtotal, descuento, ieps, iva, total, comentarios, venta_id, prospecto, vendedor_id,
      motivo_cancelacion, sucursales(codigo, nombre, cp_expedicion, direccion, telefono, lugar_expedicion), almacenes(nombre),
      clientes(nombre, razon_social, rfc, correo_facturas, telefono, es_publico_general, direccion),
      cotizacion_partidas(renglon, unidad_nombre, factor, cantidad, cantidad_base, precio_unitario, descuento, total, iva_tasa, ieps_tasa, comentario,
        productos(${PROD}))`).eq("id", id).maybeSingle(),
    cargarEmpresa(),
  ]);
  if (r.error) throw r.error;
  if (!r.data) return null;
  type Fila = { id: string; serie: string; folio: number; fecha: string; vigencia: string; estado: CotizacionDoc["estadoCotizacion"];
    subtotal: string; descuento: string; ieps: string; iva: string; total: string; comentarios: string | null; venta_id: string | null;
    prospecto: string | null; vendedor_id: string | null; motivo_cancelacion: string | null;
    sucursales: VentaDoc["sucursal"]; almacenes: { nombre: string } | null; clientes: VentaDoc["cliente"] | null;
    cotizacion_partidas: { renglon: number; unidad_nombre: string; factor: string; cantidad: string; cantidad_base: string; precio_unitario: string;
      descuento: string; total: string; iva_tasa: string; ieps_tasa: string; comentario: string | null;
      productos: { sku: string; nombre: string; unidad_base: string; m2_por_caja?: string | null; piezas_por_caja?: number | null; formato?: string | null } }[] };
  const c = r.data as unknown as Fila;
  const capturo = c.vendedor_id ? (await nombresUsuarios([c.vendedor_id]))[c.vendedor_id] ?? null : null;
  const desc = await descripcionesDe("cotizacion_partidas", "cotizacion_id", c.id);
  return {
    id: c.id, serie: c.serie, folio: c.folio, fecha: c.fecha, tipo: "contado", estado: c.estado === "cancelada" ? "cancelada" : "confirmada",
    subtotal: c.subtotal, descuento: c.descuento, ieps: c.ieps, iva: c.iva, total: c.total, pagado: "0", saldo: "0", cambio: "0",
    vencimiento: c.vigencia, vigencia: c.vigencia, comentarios: c.comentarios, motivo_cancelacion: c.motivo_cancelacion, factura_uuid: null,
    esCotizacion: true, estadoCotizacion: c.estado, ventaId: c.venta_id, capturo,
    sucursal: c.sucursales, almacen: c.almacenes?.nombre ?? "",
    cliente: c.clientes ?? { nombre: c.prospecto ?? "Público en general", razon_social: null, rfc: null, correo_facturas: null, telefono: null, es_publico_general: !c.prospecto },
    empresa,
    partidas: [...c.cotizacion_partidas].sort((a, b) => a.renglon - b.renglon).map(({ productos, unidad_nombre, ...p }) => ({
      ...p, sku: productos.sku, nombre: desc[p.renglon] ?? productos.nombre, unidad_base: productos.unidad_base, unidad: unidad_nombre,
      cantidad_entregada: "0", vendida_sin_existencia: false,
      m2_por_pieza: productos.m2_por_caja && productos.piezas_por_caja ? Number(productos.m2_por_caja) / productos.piezas_por_caja : null,
      m2_por_caja: productos.m2_por_caja ?? null, formato: productos.formato ?? null,
    })),
    pagos: [],
  };
}
