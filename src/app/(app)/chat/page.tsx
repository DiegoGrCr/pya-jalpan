"use client";
/**
 * Chat interno (0069): canal General, uno por sucursal y mensajes directos entre usuarios, con mensajes al
 * instante (Supabase Realtime) y aviso de no leídos; y «Movimientos»: lo que va pasando en las sucursales
 * (ventas, abonos, devoluciones, recepciones, traspasos, ajustes, gastos, cortes, apartados, envíos).
 */
import { confirmar } from "@/lib/dialogos";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { fmtImporte } from "@/lib/unidades";
import IconoDeMenu from "@/components/IconosMenu";

interface Mensaje { id: number; canal: string; autor_id: string; texto: string; creado_en: string; borrado: boolean }
interface Usuario { user_id: string; nombre: string; rol: string; sucursales: string | null }
interface Movimiento { fecha: string; tipo: string; sucursal_id: string | null; sucursal: string; usuario: string; texto: string; importe: number | null; enlace: string | null }
const MOVS = "movimientos";
const tz = { timeZone: "America/Mexico_City" } as const;
const dia = (iso: string) => new Date(iso).toLocaleDateString("en-CA", tz);
const diaTxt = (iso: string) => {
  const d = dia(iso), hoy = dia(new Date().toISOString());
  const ayer = dia(new Date(Date.now() - 86_400_000).toISOString());
  return d === hoy ? "Hoy" : d === ayer ? "Ayer" : new Date(iso).toLocaleDateString("es-MX", { ...tz, weekday: "long", day: "numeric", month: "long" });
};
const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-MX", { ...tz, hour: "2-digit", minute: "2-digit" });
/** Etiqueta de color por tipo de movimiento */
const TIPO: Record<string, { t: string; cls: string }> = {
  venta: { t: "Venta", cls: "bg-emerald-100 text-emerald-900" }, cancelacion: { t: "Cancelación", cls: "bg-gray-200 text-gray-800" },
  abono: { t: "Abono", cls: "bg-teal-100 text-teal-900" }, devolucion: { t: "Devolución", cls: "bg-orange-100 text-orange-900" },
  recepcion: { t: "Recepción", cls: "bg-sky-100 text-sky-900" }, traspaso: { t: "Traspaso", cls: "bg-indigo-100 text-indigo-900" },
  ajuste: { t: "Ajuste", cls: "bg-amber-100 text-amber-900" }, gasto: { t: "Gasto", cls: "bg-red-100 text-red-800" },
  retiro: { t: "Retiro", cls: "bg-red-100 text-red-800" }, ingreso: { t: "Ingreso a caja", cls: "bg-emerald-100 text-emerald-900" }, corte: { t: "Corte", cls: "bg-slate-200 text-slate-800" },
  apartado: { t: "Apartado", cls: "bg-violet-100 text-violet-900" }, envio: { t: "Envío", cls: "bg-lime-100 text-lime-900" },
};
const ETIQUETA: Record<string, string> = { venta: "Ventas", abono: "Abonos", devolucion: "Devoluciones", recepcion: "Recepciones", traspaso: "Traspasos", ajuste: "Ajustes", gasto: "Gastos", corte: "Cortes", apartado: "Apartados", envio: "Envíos" };
const iniciales = (n: string) => n.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();

export default function Chat() {
  const [yo, setYo] = useState<string | null>(null);
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [sucursales, setSucursales] = useState<{ id: string; codigo: string; nombre: string }[]>([]);
  const [noLeidos, setNoLeidos] = useState<Record<string, number>>({});
  const [ultimos, setUltimos] = useState<Record<string, string>>({});
  const [canal, setCanal] = useState<string>(MOVS);
  const [verLista, setVerLista] = useState(true);   // en el celular: lista o conversación
  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [hayMas, setHayMas] = useState(false);
  const [texto, setTexto] = useState("");
  const [buscaUsuario, setBuscaUsuario] = useState("");
  const [movs, setMovs] = useState<Movimiento[]>([]);
  const [movSuc, setMovSuc] = useState("");
  const [movTipo, setMovTipo] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const fin = useRef<HTMLDivElement>(null);

  const nombreDe = useCallback((id: string) => usuarios.find((u) => u.user_id === id)?.nombre ?? "Usuario", [usuarios]);
  const dmCon = (otro: string) => (yo ? `dm:${[yo, otro].sort().join(":")}` : "");
  const tituloCanal = (c: string) => c === MOVS ? "Movimientos de las sucursales" : c === "general" ? "General"
    : c.startsWith("suc:") ? (() => { const s = sucursales.find((x) => x.id === c.slice(4)); return s ? `Sucursal ${s.codigo} - ${s.nombre}` : "Sucursal"; })()
    : nombreDe(c.slice(3).split(":").find((x) => x !== yo) ?? "");

  // Datos base
  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data: { user } } = await sb.auth.getUser();
      setYo(user?.id ?? null);
      const [u, s] = await Promise.all([sb.rpc("chat_usuarios"), sb.from("sucursales").select("id, codigo, nombre").eq("activa", true).order("codigo")]);
      setSucursales((s.data ?? []) as { id: string; codigo: string; nombre: string }[]);
      if (u.error) { setMsg(/chat_usuarios/.test(u.error.message) ? "Falta ejecutar la migración 20261204000069_chat.sql en Supabase." : mensajeError(u.error)); return; }
      setUsuarios((u.data ?? []) as Usuario[]);
      const q = new URLSearchParams(window.location.search).get("canal");
      if (q) { setCanal(q); setVerLista(false); }
    })();
  }, []);

  const cargarNoLeidos = useCallback(async () => {
    const { data, error } = await supabase().rpc("chat_no_leidos");
    if (error) return;
    const r = (data ?? []) as { canal: string; no_leidos: number; ultimo: string }[];
    setNoLeidos(Object.fromEntries(r.map((x) => [x.canal, Number(x.no_leidos)])));
    setUltimos(Object.fromEntries(r.map((x) => [x.canal, x.ultimo])));
    window.dispatchEvent(new Event("chat:cambio"));
  }, []);
  useEffect(() => { cargarNoLeidos(); }, [cargarNoLeidos]);

  // Conversación abierta: últimos 80 mensajes, al instante los nuevos, y marcar leído
  const cargarMensajes = useCallback(async (antesDe?: string) => {
    if (canal === MOVS) return;
    let q = supabase().from("mensajes").select("id, canal, autor_id, texto, creado_en, borrado").eq("canal", canal).order("id", { ascending: false }).limit(80);
    if (antesDe) q = q.lt("creado_en", antesDe);
    const { data, error } = await q;
    if (error) { setMsg(mensajeError(error)); return; }
    const nuevos = ((data ?? []) as Mensaje[]).reverse();
    setHayMas(nuevos.length === 80);
    setMensajes((m) => (antesDe ? [...nuevos, ...m] : nuevos));
    if (!antesDe) setTimeout(() => fin.current?.scrollIntoView(), 50);
  }, [canal]);
  useEffect(() => {
    if (canal === MOVS) return;
    setMensajes([]); cargarMensajes();
    const sb = supabase();
    sb.rpc("chat_marcar_leido", { p_canal: canal }).then(() => cargarNoLeidos());
    const ch = sb.channel(`chat-${canal}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "mensajes", filter: `canal=eq.${canal}` }, (p: { eventType: string; new: Mensaje }) => {
        if (p.eventType === "INSERT") {
          setMensajes((m) => (m.some((x) => x.id === p.new.id) ? m : [...m, p.new]));
          setTimeout(() => fin.current?.scrollIntoView({ behavior: "smooth" }), 50);
          sb.rpc("chat_marcar_leido", { p_canal: canal }).then(() => cargarNoLeidos());
        } else if (p.eventType === "UPDATE") setMensajes((m) => m.map((x) => (x.id === p.new.id ? p.new : x)));
      })
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [canal, cargarMensajes, cargarNoLeidos]);

  // Mensajes de otros canales: actualiza los no leídos al instante
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel("chat-todos").on("postgres_changes", { event: "INSERT", schema: "public", table: "mensajes" }, () => cargarNoLeidos()).subscribe();
    return () => { sb.removeChannel(ch); };
  }, [cargarNoLeidos]);

  // Movimientos
  const cargarMovs = useCallback(async (antes?: string) => {
    const { data, error } = await supabase().rpc("actividad_reciente", { p: { sucursal_id: movSuc || null, antes: antes ?? null, limite: 100 } });
    if (error) { setMsg(/actividad_reciente/.test(error.message) ? "Falta ejecutar la migración 20261204000069_chat.sql en Supabase." : mensajeError(error)); return; }
    const r = (data ?? []) as Movimiento[];
    setMovs((m) => (antes ? [...m, ...r] : r));
  }, [movSuc]);
  useEffect(() => {
    if (canal !== MOVS) return;
    cargarMovs();
    const h = setInterval(() => cargarMovs(), 30_000);
    return () => clearInterval(h);
  }, [canal, cargarMovs]);
  const movsVis = useMemo(() => movs.filter((m) => !movTipo || m.tipo === movTipo || (movTipo === "gasto" && m.tipo === "retiro") || (movTipo === "venta" && m.tipo === "cancelacion")), [movs, movTipo]);

  const enviar = async () => {
    const t = texto.trim();
    if (!t || canal === MOVS) return;
    setEnviando(true);
    const { data, error } = await supabase().from("mensajes").insert({ canal, texto: t }).select("id, canal, autor_id, texto, creado_en, borrado").single();
    setEnviando(false);
    if (error) { setMsg(mensajeError(error)); return; }
    setTexto("");
    setMensajes((m) => (m.some((x) => x.id === (data as Mensaje).id) ? m : [...m, data as Mensaje]));
    setTimeout(() => fin.current?.scrollIntoView({ behavior: "smooth" }), 50);
  };
  const borrar = async (id: number) => {
    if (!(await confirmar("¿Borrar este mensaje?", { aceptar: "Borrar", peligro: true }))) return;
    const { error } = await supabase().rpc("chat_borrar", { p_id: id });
    if (error) setMsg(mensajeError(error)); else setMensajes((m) => m.map((x) => (x.id === id ? { ...x, borrado: true } : x)));
  };

  const abrir = (c: string) => { setCanal(c); setVerLista(false); setMsg(null); window.history.replaceState(null, "", `/chat?canal=${encodeURIComponent(c)}`); };
  const Insignia = ({ c }: { c: string }) => (noLeidos[c] ?? 0) > 0
    ? <span className="min-w-5 h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold grid place-items-center">{noLeidos[c]}</span> : null;
  const Opcion = ({ c, children }: { c: string; children: React.ReactNode }) => (
    <button onClick={() => abrir(c)} className={`w-full flex items-center gap-2 px-3 py-2 text-left rounded ${canal === c ? "bg-[var(--resalte)] font-semibold" : "hover:bg-[var(--resalte)]/60"}`}>
      {children}<span className="flex-1" /><Insignia c={c} />
    </button>
  );
  const otros = usuarios.filter((u) => u.user_id !== yo && (!buscaUsuario.trim() || `${u.nombre} ${u.sucursales ?? ""}`.toLowerCase().includes(buscaUsuario.trim().toLowerCase())))
    .sort((a, b) => (ultimos[dmCon(b.user_id)] ?? "").localeCompare(ultimos[dmCon(a.user_id)] ?? "") || a.nombre.localeCompare(b.nombre));

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-3 h-[calc(100vh-5rem)]">
      <h1 className="text-xl font-semibold">Chat</h1>
      {msg && <div role="alert" className="rounded px-4 py-2 bg-amber-100 text-amber-900 text-sm">{msg}</div>}
      <div className="flex-1 min-h-0 grid md:grid-cols-[260px_1fr] gap-3">
        {/* Canales */}
        <aside className={`${verLista ? "flex" : "hidden"} md:flex flex-col bg-[var(--panel)] rounded-md border border-[var(--borde)] p-2 text-sm overflow-y-auto`}>
          <Opcion c={MOVS}><IconoDeMenu nombre="reportes" />Movimientos</Opcion>
          <div className="px-3 pt-3 pb-1 text-xs uppercase tracking-wide text-[var(--tenue)]">Canales</div>
          <Opcion c="general"><span aria-hidden>#</span>General</Opcion>
          {sucursales.map((s) => <Opcion key={s.id} c={`suc:${s.id}`}><span aria-hidden>#</span>{s.codigo} - {s.nombre}</Opcion>)}
          <div className="px-3 pt-3 pb-1 text-xs uppercase tracking-wide text-[var(--tenue)]">Mensajes directos</div>
          <input className="campo !py-1 mb-1" placeholder="Buscar persona…" value={buscaUsuario} onChange={(e) => setBuscaUsuario(e.target.value)} />
          {otros.map((u) => (
            <Opcion key={u.user_id} c={dmCon(u.user_id)}>
              <span className="w-6 h-6 rounded-full bg-[var(--acento)] text-white text-[10px] grid place-items-center shrink-0">{iniciales(u.nombre)}</span>
              <span className="min-w-0"><span className="block truncate">{u.nombre}</span>{u.sucursales && <span className="block text-[10px] text-[var(--tenue)] truncate">{u.sucursales}</span>}</span>
            </Opcion>
          ))}
        </aside>

        {/* Conversación o movimientos */}
        <section className={`${verLista ? "hidden" : "flex"} md:flex flex-col min-h-0 bg-[var(--panel)] rounded-md border border-[var(--borde)]`}>
          <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--borde)]">
            <button className="md:hidden text-lg" aria-label="Volver a la lista" onClick={() => setVerLista(true)}>←</button>
            <h2 className="font-semibold flex-1 truncate">{tituloCanal(canal)}</h2>
            {canal === MOVS && <>
              <select className="campo !py-1 !w-auto text-sm" value={movTipo} onChange={(e) => setMovTipo(e.target.value)}>
                <option value="">Todo</option>{Object.entries(ETIQUETA).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
              <select className="campo !py-1 !w-auto text-sm" value={movSuc} onChange={(e) => setMovSuc(e.target.value)}>
                <option value="">Todas las sucursales</option>{sucursales.map((s) => <option key={s.id} value={s.id}>{s.codigo} - {s.nombre}</option>)}
              </select>
            </>}
          </div>

          {canal === MOVS ? (
            <div className="flex-1 overflow-y-auto px-4 py-2 text-sm">
              {movsVis.map((m, i) => (
                <Fragment key={`${m.fecha}-${i}`}>
                  {(i === 0 || dia(movsVis[i - 1].fecha) !== dia(m.fecha)) && <div className="sticky top-0 bg-[var(--panel)] py-1 text-xs font-semibold text-[var(--tenue)] first-letter:uppercase">{diaTxt(m.fecha)}</div>}
                  <div className="flex gap-3 py-1.5 border-b border-[var(--borde)]">
                    <span className={`w-24 shrink-0 self-start text-center px-1.5 py-0.5 rounded text-[11px] font-semibold ${TIPO[m.tipo]?.cls ?? "bg-gray-100"}`}>{TIPO[m.tipo]?.t ?? m.tipo}</span>
                    <span className="flex-1 min-w-0">
                      {m.enlace ? <Link className="hover:underline" href={m.enlace}>{m.texto}</Link> : m.texto}
                      <span className="block text-xs text-[var(--tenue)]">{hora(m.fecha)} · {m.sucursal}{m.usuario ? ` · ${m.usuario}` : ""}</span>
                    </span>
                    {m.importe != null && <span className={`whitespace-nowrap ${m.tipo === "cancelacion" || m.tipo === "devolucion" || m.tipo === "gasto" || m.tipo === "retiro" ? "text-[var(--peligro)]" : ""}`}>${fmtImporte(m.importe)}</span>}
                  </div>
                </Fragment>
              ))}
              {!movsVis.length && <p className="py-8 text-center text-[var(--tenue)]">Sin movimientos en los últimos 90 días.</p>}
              {movs.length >= 100 && movs.length % 100 === 0 && <div className="py-3 text-center"><button className="underline" onClick={() => cargarMovs(movs[movs.length - 1].fecha)}>Ver anteriores</button></div>}
            </div>
          ) : (<>
            <div className="flex-1 overflow-y-auto px-4 py-2 text-sm flex flex-col gap-1">
              {hayMas && <div className="text-center py-1"><button className="underline text-xs" onClick={() => cargarMensajes(mensajes[0]?.creado_en)}>Ver mensajes anteriores</button></div>}
              {mensajes.map((m, i) => {
                const mio = m.autor_id === yo;
                const nuevoDia = i === 0 || dia(mensajes[i - 1].creado_en) !== dia(m.creado_en);
                const mismoAutor = !nuevoDia && i > 0 && mensajes[i - 1].autor_id === m.autor_id;
                return (
                  <Fragment key={m.id}>
                    {nuevoDia && <div className="text-center text-xs text-[var(--tenue)] my-2 first-letter:uppercase">{diaTxt(m.creado_en)}</div>}
                    <div className={`group flex ${mio ? "justify-end" : "justify-start"}`}>
                      <div className={`max-w-[80%] rounded-lg px-3 py-1.5 ${mio ? "bg-[var(--acento)] text-white" : "bg-[var(--resalte)]"} ${m.borrado ? "opacity-60 italic" : ""}`}>
                        {!mio && !mismoAutor && !canal.startsWith("dm:") && <div className="text-xs font-semibold text-[var(--acento)]">{nombreDe(m.autor_id)}</div>}
                        <div className="whitespace-pre-wrap break-words">{m.borrado ? "Mensaje borrado" : m.texto}</div>
                        <div className={`text-[10px] text-right ${mio ? "text-white/70" : "text-[var(--tenue)]"}`}>{hora(m.creado_en)}
                          {mio && !m.borrado && <button className="ml-2 underline hidden group-hover:inline" onClick={() => borrar(m.id)}>borrar</button>}</div>
                      </div>
                    </div>
                  </Fragment>
                );
              })}
              {!mensajes.length && <p className="py-8 text-center text-[var(--tenue)]">Todavía no hay mensajes. Escribe el primero.</p>}
              <div ref={fin} />
            </div>
            <div className="border-t border-[var(--borde)] p-2 flex gap-2 items-end">
              <textarea className="campo flex-1 resize-none" rows={2} maxLength={2000} placeholder="Escribe un mensaje… (Enter envía, Shift+Enter salta de línea)" value={texto}
                onChange={(e) => setTexto(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); } }} />
              <button className="btn-primario" disabled={enviando || !texto.trim()} onClick={enviar}>Enviar</button>
            </div>
          </>)}
        </section>
      </div>
    </div>
  );
}
