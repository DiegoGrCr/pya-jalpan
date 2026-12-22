"use client";
/**
 * Catálogos en PDF (0062): lista, abrir, subir y quitar. Con `proveedor` muestra los de sus marcas y los
 * generales de ese proveedor; sin él, todos (con buscador). Los PDF están en la carpeta privada "catalogos"
 * de Supabase Storage y se abren con un enlace temporal.
 */
import { confirmar } from "@/lib/dialogos";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { fechaMx } from "@/lib/documentoVenta";

interface Catalogo { id: string; titulo: string; ruta: string | null; url?: string | null; tamano: number | null; subido_en: string; marca_id: string | null; proveedor_id: string | null;
  marcas: { nombre: string } | null; proveedores: { nombre: string } | null }
type Marca = { id: string; nombre: string };
const MAX = 50 * 1024 * 1024;
const tamanoTxt = (b: number | null) => (b == null ? "" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const FALTA = "Falta ejecutar la migración 20261130000062_catalogos_pdf.sql en Supabase.";
const FALTA_ENLACE = "Para guardar enlaces falta ejecutar la migración 20261130000063_orden_existencias_catalogo_enlace.sql en Supabase.";

export default function Catalogos({ proveedor }: { proveedor?: { id: string; nombre: string; marcas: Marca[] } }) {
  const [lista, setLista] = useState<Catalogo[] | null>(null);
  const [marcas, setMarcas] = useState<Marca[]>(proveedor?.marcas ?? []);
  const [puede, setPuede] = useState(false);
  const [texto, setTexto] = useState("");
  const [subir, setSubir] = useState<{ duenio: string; titulo: string; archivo: File | null; modo: "enlace" | "archivo"; url: string } | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);

  const provId = proveedor?.id ?? "";
  const marcasIds = (proveedor?.marcas ?? []).map((m) => m.id).join(",");
  const cargar = useCallback(async () => {
    const sb = supabase();
    const consulta = (extra: string) => {
      let q = sb.from("catalogos").select(`id, titulo, ruta, tamano, subido_en, marca_id, proveedor_id, marcas(nombre), proveedores(nombre)${extra}`).order("subido_en", { ascending: false }).limit(500);
      if (provId) q = q.or(`proveedor_id.eq.${provId}${marcasIds ? `,marca_id.in.(${marcasIds})` : ""}`);
      return q;
    };
    let { data, error } = await consulta(", url");
    if (error && /url/.test(error.message)) ({ data, error } = await consulta(""));
    if (error) { setMsg({ tipo: "error", texto: /catalogos/.test(error.message) ? FALTA : mensajeError(error) }); setLista([]); return; }
    setLista((data ?? []) as unknown as Catalogo[]);
  }, [provId, marcasIds]);
  useEffect(() => {
    cargar();
    const sb = supabase();
    sb.rpc("puede_catalogos").then(({ data }: { data: unknown }) => setPuede(data === true));
    if (!provId) sb.from("marcas").select("id, nombre").order("nombre").then(({ data }: { data: unknown }) => setMarcas((data ?? []) as Marca[]));
  }, [cargar, provId]);

  const t = texto.trim().toLowerCase();
  const vis = useMemo(() => (lista ?? []).filter((c) => !t || `${c.titulo} ${c.marcas?.nombre ?? ""} ${c.proveedores?.nombre ?? ""}`.toLowerCase().includes(t))
    .sort((a, b) => (a.marcas?.nombre ?? a.proveedores?.nombre ?? "").localeCompare(b.marcas?.nombre ?? b.proveedores?.nombre ?? "") || b.subido_en.localeCompare(a.subido_en)), [lista, t]);

  const abrir = async (c: Catalogo, descargar = false) => {
    if (c.url && !c.ruta) { window.open(c.url, "_blank", "noopener"); return; }
    if (!c.ruta) return;
    const w = descargar ? null : window.open("", "_blank");   // se abre ya (si se abre después del await, el navegador lo bloquea)
    const { data, error } = await supabase().storage.from("catalogos").createSignedUrl(c.ruta, 3600, descargar ? { download: `${c.titulo}.pdf` } : undefined);
    if (error || !data) { w?.close(); setMsg({ tipo: "error", texto: mensajeError(error ?? new Error("No se pudo abrir el catálogo.")) }); return; }
    if (w) w.location.href = data.signedUrl; else window.location.href = data.signedUrl;
  };

  const guardar = async () => {
    if (!subir) return;
    if (subir.modo === "enlace") {
      const url = subir.url.trim();
      if (!/^https?:\/\//i.test(url)) { setMsg({ tipo: "error", texto: "El enlace debe empezar con https://" }); return; }
      const [tipo, id] = subir.duenio.split(":");
      setTrabajando(true); setMsg(null);
      try {
        const { error } = await supabase().rpc("guardar_catalogo", { p: { [tipo === "m" ? "marca_id" : "proveedor_id"]: id, titulo: subir.titulo, url } });
        if (error) throw /PDF|ruta|null value/i.test(error.message) ? new Error(FALTA_ENLACE) : error;
        setMsg({ tipo: "ok", texto: `Enlace «${subir.titulo}» guardado.` }); setSubir(null); await cargar();
      } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
      return;
    }
    if (!subir.archivo) return;
    const f = subir.archivo;
    if (f.type !== "application/pdf" && !/\.pdf$/i.test(f.name)) { setMsg({ tipo: "error", texto: "El archivo debe ser PDF." }); return; }
    if (f.size > MAX) { setMsg({ tipo: "error", texto: `El PDF pesa ${tamanoTxt(f.size)}; el máximo es 50 MB. Comprímelo (p. ej. con ilovepdf.com) y vuelve a intentar.` }); return; }
    const [tipo, id] = subir.duenio.split(":");
    setTrabajando(true); setMsg(null);
    const sb = supabase();
    const ruta = `${tipo === "m" ? id : `proveedor-${id}`}/${Date.now()}-${f.name.normalize("NFD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(-60)}`;
    try {
      const up = await sb.storage.from("catalogos").upload(ruta.toLowerCase().endsWith(".pdf") ? ruta : `${ruta}.pdf`, f, { contentType: "application/pdf" });
      if (up.error) throw /bucket|not found/i.test(up.error.message) ? new Error(FALTA) : up.error;
      const { error } = await sb.rpc("guardar_catalogo", { p: { [tipo === "m" ? "marca_id" : "proveedor_id"]: id, titulo: subir.titulo, ruta: up.data.path, tamano: f.size } });
      if (error) { await sb.storage.from("catalogos").remove([up.data.path]); throw error; }
      setMsg({ tipo: "ok", texto: `Catálogo «${subir.titulo}» subido.` }); setSubir(null); await cargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const quitar = async (c: Catalogo) => {
    if (!(await confirmar(`¿Quitar el catálogo «${c.titulo}»?${c.ruta ? "\nSe borra el PDF." : ""}`, { aceptar: "Quitar", peligro: true }))) return;
    setTrabajando(true);
    try {
      const { data, error } = await supabase().rpc("borrar_catalogo", { p_id: c.id });
      if (error) throw error;
      if (data) await supabase().storage.from("catalogos").remove([data as string]);
      setMsg({ tipo: "ok", texto: "Catálogo quitado." }); await cargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const opciones = [...(proveedor ? [{ v: `p:${proveedor.id}`, t: `General de ${proveedor.nombre}` }] : []), ...marcas.map((m) => ({ v: `m:${m.id}`, t: m.nombre }))];

  return (
    <div className="flex flex-col gap-3 text-sm">
      {msg && <div role={msg.tipo === "ok" ? "status" : "alert"} className={`rounded px-3 py-2 ${msg.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{msg.texto}</div>}
      <div className="flex flex-wrap gap-2 items-end">
        {!proveedor && <label className="flex-1 min-w-48">Buscar<input className="campo" placeholder="Marca o título" value={texto} onChange={(e) => setTexto(e.target.value)} /></label>}
        {puede && !subir && <button className="btn-primario ml-auto" onClick={() => setSubir({ duenio: opciones[0]?.v ?? "", titulo: "", archivo: null, modo: "enlace", url: "" })}>+ Agregar catálogo</button>}
      </div>

      {subir && (
        <div className="rounded border border-[var(--acento)] p-3 grid gap-3 sm:grid-cols-2">
          <label>¿De qué marca?<select className="campo" value={subir.duenio} onChange={(e) => setSubir({ ...subir, duenio: e.target.value })}>
            <option value="">— Elige —</option>{opciones.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}</select>
            {proveedor && !proveedor.marcas.length && <span className="text-xs text-[var(--tenue)]">Asigna sus marcas al editar el proveedor para subir catálogos por marca.</span>}</label>
          <label>Título<input className="campo" placeholder="p. ej. Catálogo 2026" value={subir.titulo} onChange={(e) => setSubir({ ...subir, titulo: e.target.value })} /></label>
          <div className="sm:col-span-2 flex flex-wrap gap-4">
            <label className="flex items-center gap-2"><input type="radio" checked={subir.modo === "enlace"} onChange={() => setSubir({ ...subir, modo: "enlace" })} />
              Pegar enlace <span className="text-xs text-[var(--tenue)]">(recomendado: no ocupa espacio)</span></label>
            <label className="flex items-center gap-2"><input type="radio" checked={subir.modo === "archivo"} onChange={() => setSubir({ ...subir, modo: "archivo" })} /> Subir el PDF</label>
          </div>
          {subir.modo === "enlace" ? (
            <label className="sm:col-span-2">Enlace al catálogo
              <input className="campo" type="url" placeholder="https://… (página de la marca, Google Drive, Dropbox…)" value={subir.url} onChange={(e) => setSubir({ ...subir, url: e.target.value })} />
              <span className="text-xs text-[var(--tenue)]">Si está en Google Drive, compártelo como «Cualquier persona con el enlace».</span></label>
          ) : (
          <label className="sm:col-span-2">Archivo PDF (máx. 50 MB)
            <input type="file" accept="application/pdf,.pdf" className="campo" onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setSubir({ ...subir, archivo: f, titulo: subir.titulo || (f ? f.name.replace(/\.pdf$/i, "") : "") });
            }} />
            {subir.archivo && <span className={`text-xs ${subir.archivo.size > MAX ? "text-[var(--peligro)]" : "text-[var(--tenue)]"}`}>{tamanoTxt(subir.archivo.size)}</span>}</label>
          )}
          <div className="sm:col-span-2 flex justify-end gap-3">
            <button className="underline" onClick={() => setSubir(null)}>Cancelar</button>
            <button className="btn-primario" disabled={trabajando || !subir.duenio || !subir.titulo.trim() || (subir.modo === "enlace" ? !subir.url.trim() : !subir.archivo)} onClick={guardar}>
              {trabajando ? "Guardando…" : subir.modo === "enlace" ? "Guardar enlace" : "Subir"}</button>
          </div>
        </div>
      )}

      {lista === null ? <p className="text-[var(--tenue)]">Cargando catálogos…</p> : !vis.length ? (
        <p className="text-[var(--tenue)] py-4 text-center">{proveedor ? "Este proveedor todavía no tiene catálogos." : t ? "No hay catálogos con esa búsqueda." : "Todavía no hay catálogos."}
          {puede && " Agrégalos con «+ Agregar catálogo»."}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--borde)] border border-[var(--borde)] rounded">
          {vis.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3 py-2">
              {c.ruta ? <span className="w-9 h-11 shrink-0 rounded bg-red-50 text-red-700 text-[10px] font-bold grid place-items-center border border-red-200">PDF</span>
                : <span className="w-9 h-11 shrink-0 rounded bg-sky-50 text-sky-700 text-[10px] font-bold grid place-items-center border border-sky-200">LINK</span>}
              <span className="flex-1 min-w-0">
                <button className="underline font-medium text-left" onClick={() => abrir(c)}>{c.titulo}</button>
                <span className="block text-xs text-[var(--tenue)]">{c.marcas?.nombre ?? `General de ${c.proveedores?.nombre ?? ""}`} · {c.ruta ? tamanoTxt(c.tamano) : "enlace"} · {fechaMx(c.subido_en)}</span>
              </span>
              <button className="px-2 h-7 rounded border border-[var(--acento)] text-[var(--acento)] text-xs" onClick={() => abrir(c)}>Ver</button>
              {c.ruta && <button className="px-2 h-7 rounded border border-[var(--borde)] text-xs" onClick={() => abrir(c, true)}>Descargar</button>}
              {puede && <button className="text-[var(--peligro)] text-xs underline" disabled={trabajando} onClick={() => quitar(c)}>Quitar</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
