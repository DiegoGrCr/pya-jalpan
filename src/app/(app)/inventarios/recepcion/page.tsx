"use client";
/**
 * Inventarios › Recepción de mercancía: folio, fecha, proveedor, almacén, cantidad recibida, sucursal que recibió
 * y nombre de quien recibió. «Cancelada» se marca junto al folio. Cada entrada sube existencias y actualiza el costo promedio.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { fmtImporte } from "@/lib/unidades";
import { fechaMx, nombresUsuarios } from "@/lib/documentoVenta";
import { EsqueletoFilas } from "@/components/Esqueleto";
import { BotonAccion } from "@/components/Iconos";

interface Fila {
  id: string; serie: string; folio: number; fecha: string; documento_proveedor: string | null; estado: "aplicada" | "cancelada"; referencia?: string | null;
  total: string; subtotal: string; iva: string; tipo_documento: string | null; usuario_id: string | null; proveedores: { nombre: string } | null; almacenes: { nombre: string } | null;
  sucursales: { codigo: string; nombre: string } | null; recibio_nombre?: string | null;
  entrada_partidas: { cantidad: string; unidades_venta: { nombre: string } | null }[];
}
/** "12 CAJA, 30 PIEZA" a partir de los renglones */
const cantidadDe = (x: Fila) => {
  const m = new Map<string, number>();
  for (const p of x.entrada_partidas ?? []) { const u = p.unidades_venta?.nombre ?? ""; m.set(u, (m.get(u) ?? 0) + Number(p.cantidad)); }
  return [...m.entries()].map(([u, n]) => `${Math.round(n * 1000) / 1000} ${u}`).join(", ");
};
const tz = { timeZone: "America/Mexico_City" } as const;
const hoy = () => new Date().toLocaleDateString("en-CA", tz);
const haceDias = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString("en-CA", tz); };

export default function Recepcion() {
  const [filas, setFilas] = useState<Fila[]>([]);
  const [nombres, setNombres] = useState<Record<string, string>>({});
  const [desde, setDesde] = useState(haceDias(30));
  const [hasta, setHasta] = useState(hoy());
  const [texto, setTexto] = useState("");
  const [cargando, setCargando] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true); setMsg(null);
    try {
      let q = supabase().from("entradas")
        .select("id, serie, folio, fecha, documento_proveedor, estado, total, subtotal, iva, tipo_documento, usuario_id, proveedores(nombre), almacenes(nombre), sucursales(codigo, nombre), entrada_partidas(cantidad, unidades_venta(nombre))")
        .order("fecha", { ascending: false }).limit(500);
      if (desde) q = q.gte("fecha", `${desde}T00:00:00-06:00`);
      if (hasta) q = q.lte("fecha", `${hasta}T23:59:59.999-06:00`);
      const { data, error } = await q;
      if (error) {
        if (/total|subtotal|tipo_documento/.test(error.message)) throw new Error("Falta ejecutar la migración 20261120000047_recepcion_mercancia.sql en Supabase.");
        throw error;
      }
      let f = (data ?? []) as unknown as Fila[];
      // Identificador del documento (0064), si ya existe la columna
      let rf = f.length ? await supabase().from("entradas").select("id, referencia, recibio_nombre").in("id", f.map((x) => x.id)) : { data: [], error: null };
      if (rf.error) rf = await supabase().from("entradas").select("id, referencia").in("id", f.map((x) => x.id));   // falta la 0065
      if (!rf.error) { const m = new Map(((rf.data ?? []) as { id: string; referencia: string | null; recibio_nombre?: string | null }[]).map((x) => [x.id, x]));
        f = f.map((x) => ({ ...x, referencia: m.get(x.id)?.referencia ?? null, recibio_nombre: m.get(x.id)?.recibio_nombre ?? null })); }
      const t = texto.trim().toLowerCase();
      if (t) f = f.filter((x) => `${x.serie} ${x.folio} ${x.serie}${x.folio} ${x.proveedores?.nombre ?? ""} ${x.documento_proveedor ?? ""} ${x.referencia ?? ""} ${x.recibio_nombre ?? ""}`.toLowerCase().includes(t));
      setFilas(f);
      const ids = f.map((x) => x.usuario_id ?? "").filter(Boolean);
      if (ids.length) setNombres(await nombresUsuarios(ids));
    } catch (e) { setMsg(mensajeError(e)); } finally { setCargando(false); }
  }, [desde, hasta, texto]);
  useEffect(() => { const h = setTimeout(cargar, 250); return () => clearTimeout(h); }, [cargar]);

  const total = filas.filter((x) => x.estado === "aplicada").reduce((s, x) => s + Number(x.total), 0);

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold">Recepción de mercancía</h1>
        <Link href="/inventarios/recepcion/nueva" className="btn-primario">+ Nueva recepción</Link>
      </div>
      {msg && <div role="alert" className="rounded px-4 py-2 bg-amber-100 text-amber-900">{msg}</div>}
      <section className="filtros bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 grid gap-3 sm:grid-cols-[2fr_1fr_1fr] items-end text-sm">
        <label>Buscar<input className="campo" placeholder="Folio, proveedor, factura o código" value={texto} onChange={(e) => setTexto(e.target.value)} /></label>
        <label>Desde<input type="date" className="campo" value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta<input type="date" className="campo" value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
      </section>
      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] overflow-x-auto">
        <table className="w-full text-sm min-w-[820px]">
          <thead style={{ color: "var(--acento)" }}><tr className="text-left border-b border-[var(--borde)]">
            <th className="p-2 font-normal">Folio</th><th className="font-normal">Fecha</th><th className="font-normal">Proveedor</th>
            <th className="font-normal">Almacén</th><th className="font-normal">Cantidad</th><th className="font-normal">Recibió (sucursal)</th>
            <th className="font-normal">Recibió (nombre)</th><th className="pr-2" /></tr></thead>
          <tbody>
            {cargando && !filas.length && <EsqueletoFilas columnas={8} />}
            {filas.map((x) => (
              <tr key={x.id} className="border-b border-[var(--borde)]">
                <td className="p-2 whitespace-nowrap"><Link className="underline" href={`/inventarios/recepcion/${x.id}`}>{x.serie} {x.folio}</Link>
                  {x.estado === "cancelada" && <span className="ml-1 px-1.5 rounded text-xs bg-gray-200 text-gray-700" title="Se canceló: el material se descontó otra vez">Cancelada</span>}</td>
                <td className="whitespace-nowrap pr-3">{fechaMx(x.fecha)}</td>
                <td className="pr-3">{x.proveedores?.nombre ?? "—"}
                  {(x.documento_proveedor || x.referencia) && <div className="text-xs text-[var(--tenue)]">{x.documento_proveedor ?? ""}{x.documento_proveedor && x.referencia ? " · " : ""}{x.referencia ?? ""}</div>}</td>
                <td className="pr-3">{x.almacenes?.nombre}</td>
                <td className="pr-3">{cantidadDe(x)}<div className="text-xs text-[var(--tenue)]">{x.entrada_partidas?.length ?? 0} producto{x.entrada_partidas?.length === 1 ? "" : "s"}</div></td>
                <td className="pr-3">{x.sucursales ? `${x.sucursales.codigo} - ${x.sucursales.nombre}` : "—"}</td>
                <td className="pr-3">{x.recibio_nombre || <span className="text-[var(--tenue)]">—</span>}
                  <div className="text-xs text-[var(--tenue)]">Capturó: {x.usuario_id ? nombres[x.usuario_id] ?? "" : ""}</div></td>
                <td className="pr-2 py-1 text-right"><BotonAccion tipo="abrir" titulo={`Ver detalle de ${x.serie} ${x.folio}`} href={`/inventarios/recepcion/${x.id}`} /></td>
              </tr>
            ))}
            {!cargando && !filas.length && <tr><td colSpan={8} className="p-6 text-center text-[var(--tenue)]">No hay recepciones con esos filtros.</td></tr>}
          </tbody>
        </table>
      </section>
      {!cargando && filas.length > 0 && <div className="text-sm text-[var(--tenue)]">{filas.length} recepcion{filas.length === 1 ? "" : "es"} · Total recibido (con IVA) ${fmtImporte(total)}</div>}
    </div>
  );
}
