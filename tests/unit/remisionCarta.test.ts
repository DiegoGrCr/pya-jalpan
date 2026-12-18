/** Formato carta de la remisión (0081): condiciones por secciones, textos y que el PDF se genere en todos los casos. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { nombrePropio, repartirColumnas, seccionesCondiciones, telefonoBonito, unidadBonita } from "@/lib/condiciones";
import { generarPdf, EMPRESA_VACIA, type VentaDoc, type PartidaDoc } from "@/lib/documentoVenta";
import { TEMPORADAS, type Temporada } from "@/lib/temporadas";

const nuevas = readFileSync("supabase/migrations/20261216000081_remision_formato.sql", "utf8").split("$c$")[1];

describe("condiciones por secciones", () => {
  it("títulos en su línea, un párrafo por línea, secciones separadas por línea vacía", () => {
    const s = seccionesCondiciones(nuevas);
    expect(s.map((x) => x.titulo)).toEqual(["Material", "Cambios y devoluciones", "Entrega", "Almacenaje"]);
    expect(s.map((x) => x.parrafos.length)).toEqual([4, 5, 3, 2]);
  });

  it("el texto anterior (un bloque con «-») se parte en párrafos y no repite el «Recibí material…»", () => {
    const s = seccionesCondiciones("CONDICIONES GENERALES:\n-Primera regla de ejemplo. -Segunda regla de ejemplo, con 1a. y 2a. -Tercera.\nOtra línea larga de condiciones de ejemplo que sigue. -Cuarta.\nRecibí material amparado por esta factura a mi entera satisfacción.");
    expect(s).toHaveLength(1);
    expect(s[0].titulo).toBe("CONDICIONES GENERALES");
    expect(s[0].parrafos).toEqual(["Primera regla de ejemplo.", "Segunda regla de ejemplo, con 1a. y 2a.", "Tercera.",
      "Otra línea larga de condiciones de ejemplo que sigue.", "Cuarta."]);
  });

  it("texto pegado de Word/PDF: viñetas «·», títulos con abreviatura y renglones cortados", () => {
    const pegado = [
      "Material ", "·Cerámicos varían en tono y calibre; revise que sus cajas de 1a. ", "coincidan antes de instalar. ",
      "·Siga las instrucciones de instalación. ", "", " Precios e I.V.A. ", "·Precios ya incluyen I.V.A. ",
      "·Al facturar, el I.V.A. se desglosa. ", "", "\u00a0", "Almacenaje ",
      "·Tras 30 días se cobrarán $100.00 M.N. por semana de almacenaje ", "·Pasados 90 días, no nos hacemos ",
      "responsables del material pendiente.",
    ].join("\r\n");
    expect(seccionesCondiciones(pegado)).toEqual([
      { titulo: "Material", parrafos: ["Cerámicos varían en tono y calibre; revise que sus cajas de 1a. coincidan antes de instalar.",
        "Siga las instrucciones de instalación."] },
      { titulo: "Precios e I.V.A.", parrafos: ["Precios ya incluyen I.V.A.", "Al facturar, el I.V.A. se desglosa."] },
      { titulo: "Almacenaje", parrafos: ["Tras 30 días se cobrarán $100.00 M.N. por semana de almacenaje",
        "Pasados 90 días, no nos hacemos responsables del material pendiente."] },
    ]);
  });

  it("párrafo sin viñeta cortado y «Recibí…» cortado no se pegan donde no van", () => {
    const s = seccionesCondiciones("Entrega\nLa entrega se hace en planta\nbaja.\nOtra regla.\nRecibí material amparado por esta nota a mi\nentera satisfacción.");
    expect(s).toEqual([{ titulo: "Entrega", parrafos: ["La entrega se hace en planta baja.", "Otra regla."] }]);
  });

  it("reparte en columnas seguidas sin que una quede muy alta", () => {
    expect(repartirColumnas([30, 50, 20, 15], 3)).toEqual([[0], [1], [2, 3]]);
    expect(repartirColumnas([10, 10], 3)).toEqual([[0], [1]]);
    expect(repartirColumnas([], 3)).toEqual([]);
  });

  it("textos de la hoja", () => {
    expect(nombrePropio("JUAN PEREZ DE LA CRUZ")).toBe("Juan Perez de la Cruz");
    expect(nombrePropio("MATERIALES DE EJEMPLO SA DE CV")).toBe("Materiales de Ejemplo SA de CV");
    expect(nombrePropio("Ya Escrito Bien")).toBe("Ya Escrito Bien");
    expect(telefonoBonito("4410000000")).toBe("441 000 0000");
    expect(unidadBonita("M2")).toBe("m²");
    expect(unidadBonita("PIEZA")).toBe("Pieza");
  });
});

const partida = (renglon: number, extra: Partial<PartidaDoc> = {}): PartidaDoc => ({
  renglon, sku: `EJ-${renglon}`, nombre: "Producto de ejemplo", unidad: "PIEZA", unidad_base: "PIEZA", factor: "1", cantidad: "2", cantidad_base: "2",
  cantidad_entregada: "0", precio_unitario: "100", descuento: "0", total: "200.00", iva_tasa: "0", ieps_tasa: "0", vendida_sin_existencia: false,
  almacen: "Almacén de ejemplo", ...extra,
});
const venta = (extra: Partial<VentaDoc> = {}, n = 3): VentaDoc => ({
  id: "x", serie: "EJV", folio: 1, fecha: "2026-12-16T18:00:00Z", tipo: "contado", estado: "confirmada",
  subtotal: String(n * 200), descuento: "0", ieps: "0", iva: "0", total: String(n * 200), pagado: "100", saldo: String(n * 200 - 100), cambio: "0",
  vencimiento: null, comentarios: "Nota de ejemplo", motivo_cancelacion: null, factura_uuid: null,
  sucursal: { codigo: "EJ", nombre: "Sucursal de ejemplo", cp_expedicion: null, direccion: null, telefono: null, lugar_expedicion: null },
  almacen: "Almacén de ejemplo",
  cliente: { nombre: "Cliente de ejemplo", razon_social: null, rfc: "XAXX010101000", correo_facturas: null, telefono: null, es_publico_general: false },
  empresa: { ...EMPRESA_VACIA, nombre_emisor: "EMISOR DE EJEMPLO", nombre_comercial: "Comercio de ejemplo", condiciones_venta: nuevas, decoracion_temporada: false },
  partidas: Array.from({ length: n }, (_, i) => partida(i + 1, i === 0 ? { unidad: "M2", unidad_base: "PIEZA", cantidad: "45.175714", m2_por_pieza: 0.18, m2_por_caja: "1.27" } : {})),
  pagos: [{ forma: "efectivo", importe: "100", referencia: null }],
  envio: { fecha: "2026-12-18", hora: "9:00", destino: "Destino de ejemplo", direccion: null, chofer: "Chofer de ejemplo", telefono: null, estado: "programado" },
  ...extra,
});
const paginas = async (b: Blob) => (new TextDecoder("latin1").decode(await b.arrayBuffer()).match(/\/Type \/Page\b/g) ?? []).length;

describe("PDF carta", () => {
  it("remisión, cotización, cancelada y sin condiciones se generan", async () => {
    expect(await paginas(await generarPdf(venta(), "carta"))).toBe(1);
    expect(await paginas(await generarPdf(venta({ esCotizacion: true, vigencia: "2026-12-30", pagos: [] }), "carta"))).toBe(1);
    expect(await paginas(await generarPdf(venta({ estado: "cancelada", motivo_cancelacion: "Prueba" }), "carta"))).toBe(1);
    expect(await paginas(await generarPdf(venta({ empresa: { ...EMPRESA_VACIA, remision_firma: false } }), "carta"))).toBe(1);
  });

  it("cada temporada se dibuja con y sin logotipo del encabezado", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    for (const temporada of Object.keys(TEMPORADAS) as Temporada[]) {
      for (const logo_principal of [png, null]) {
        const v = venta({ temporada }, 30);
        expect(await paginas(await generarPdf({ ...v, empresa: { ...v.empresa, logo_principal } }, "carta"))).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("el recuadro «Notas» solo sale si la venta trae notas", async () => {
    const conNotas = async (v: VentaDoc) => new TextDecoder("latin1").decode(await (await generarPdf(v, "carta")).arrayBuffer()).includes("(Notas) Tj");
    expect(await conNotas(venta())).toBe(true);
    expect(await conNotas(venta({ esCotizacion: true, vigencia: "2026-12-30", pagos: [] }))).toBe(true);
    for (const comentarios of [null, "", "   \n "]) {
      expect(await conNotas(venta({ comentarios }))).toBe(false);
      expect(await conNotas(venta({ comentarios, esCotizacion: true, vigencia: "2026-12-30", pagos: [] }))).toBe(false);
    }
  });

  it("muchas partidas pasan a una segunda hoja", async () => {
    expect(await paginas(await generarPdf(venta({}, 30), "carta"))).toBeGreaterThanOrEqual(2);
  });
});
