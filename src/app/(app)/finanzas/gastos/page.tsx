"use client";
/**
 * Finanzas › Gastos: lo que se pagó con dinero de las sucursales (renta, fletes, sueldos…), con filtros,
 * totales por categoría como la hoja de la contadora (gastos fijos, variables y total) y por forma de pago,
 * y exportación a Excel. Se registran aquí (+ Registrar gasto, p. ej. lo que se paga por transferencia desde
 * matriz) o desde el corte de caja de la sucursal.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { traerTodo } from "@/lib/supabase/todo";
import { sucursalPredeterminada } from "@/lib/usuarios";
import { fmtImporte } from "@/lib/unidades";
import { FORMAS_PAGO, fechaMx, nombresUsuarios } from "@/lib/documentoVenta";
import { FORMAS_GASTO, GRUPOS_GASTO, libroGastos, resumenGastos } from "@/lib/gastos";
import { descargarLibro } from "@/lib/rol";
import { EsqueletoFilas } from "@/components/Esqueleto";
import GastoDialogo, { type SucursalGasto } from "@/components/GastoDialogo";

interface Fila {
  id: string; fecha: string; importe: string; concepto: string; categoria: string | null; forma: string; proveedor: string | null;
  usuario_id: string | null; cancelado: boolean; corte_id: string | null; sucursal_id: string; sucursales: { codigo: string; nombre: string } | null;
  con_factura?: boolean; factura_folio?: string | null;
}
const tz = { timeZone: "America/Mexico_City" } as const;
const hoy = () => new Date().toLocaleDateString("en-CA", tz);
const inicioMes = () => `${hoy().slice(0, 7)}-01`;
const $ = (n: number | string) => `$${fmtImporte(Number(n))}`;

export default function Gastos() {
  const [sucursales, setSucursales] = useState<{ id: string; codigo: string; nombre: string }[]>([]);
  const [sucursal, setSucursal] = useState("");
  const [desde, setDesde] = useState(inicioMes());
  const [hasta, setHasta] = useState(hoy());
  const [categoria, setCategoria] = useState("");
  const [forma, setForma] = useState("");
  const [texto, setTexto] = useState("");
  const [factura, setFactura] = useState<"" | "si" | "no">("");
  const [filas, setFilas] = useState<Fila[]>([]);
  const [nombres, setNombres] = useState<Record<string, string>>({});
  const [cargando, setCargando] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  // Sucursales donde el usuario puede registrar gastos (las suyas; si no tiene asignadas, todas)
  const [mias, setMias] = useState<SucursalGasto[]>([]);
  const [registrando, setRegistrando] = useState(false);
  const [editando, setEditando] = useState<string | null>(null);
  /** Sucursal predeterminada del usuario: la que sale al registrar un gasto si no hay filtro de sucursal */
  const [predeterminada, setPredeterminada] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data } = await sb.from("sucursales").select("id, codigo, nombre").eq("activa", true).order("codigo");
      const todas = (data ?? []) as SucursalGasto[];
      setSucursales(todas);
      const { data: { user } } = await sb.auth.getUser();
      const [{ data: us }, pred] = await Promise.all([
        sb.from("usuario_sucursales").select("sucursal_id").eq("user_id", user?.id ?? ""),
        sucursalPredeterminada(sb, user?.id),
      ]);
      const ids = new Set(((us ?? []) as { sucursal_id: string }[]).map((x) => x.sucursal_id));
      setMias(ids.size ? todas.filter((x) => ids.has(x.id)) : todas);
      setPredeterminada(pred);
    })();
  }, []);
  useEffect(() => { if (!ok) return; const t = setTimeout(() => setOk(null), 4000); return () => clearTimeout(t); }, [ok]);

  const cargar = useCallback(async () => {
    setCargando(true); setMsg(null);
    try {
      const sel = (extra: string) => traerTodo<Fila>(() => {
        let q = supabase().from("retiros_caja")
        .select(`id, fecha, importe, concepto, categoria, forma, proveedor, usuario_id, cancelado, corte_id, sucursal_id, sucursales(codigo, nombre)${extra}`)
        .eq("tipo", "gasto").eq("cancelado", false).order("fecha", { ascending: false }).order("id");
      if (sucursal) q = q.eq("sucursal_id", sucursal);
      if (desde) q = q.gte("fecha", `${desde}T00:00:00-06:00`);
      if (hasta) q = q.lte("fecha", `${hasta}T23:59:59.999-06:00`);
      if (categoria) q = q.eq("categoria", categoria);
      if (forma) q = q.eq("forma", forma);
        if (factura && extra) q = q.eq("con_factura", factura === "si");
        return q;
      });
      let { data, error } = await sel(", con_factura, factura_folio");
      if (error && /con_factura|factura_folio/.test(error.message)) ({ data, error } = await sel(""));   // falta la 0058
      if (error) {
        if (/tipo|categoria|forma|proveedor/.test(error.message)) throw new Error("Falta ejecutar la migración 20261119000040_gastos.sql en Supabase.");
        if (/retiros_caja/.test(error.message)) throw new Error("Falta ejecutar la migración 20261119000039_corte_caja.sql en Supabase.");
        throw error;
      }
      let f = data;
      const t = texto.trim().toLowerCase();
      if (t) f = f.filter((x) => `${x.concepto} ${x.proveedor ?? ""} ${x.categoria ?? ""}`.toLowerCase().includes(t));
      setFilas(f);
      const ids = f.map((x) => x.usuario_id ?? "").filter(Boolean);
      if (ids.length) setNombres(await nombresUsuarios(ids));
    } catch (e) { setMsg(mensajeError(e)); } finally { setCargando(false); }
  }, [sucursal, desde, hasta, categoria, forma, texto, factura]);
  useEffect(() => { const h = setTimeout(cargar, 250); return () => clearTimeout(h); }, [cargar]);

  const total = useMemo(() => filas.reduce((s, x) => s + Number(x.importe), 0), [filas]);
  const resumen = useMemo(() => resumenGastos(filas), [filas]);
  const porForma = useMemo(() => FORMAS_GASTO.map((f) => [f, filas.filter((x) => x.forma === f).reduce((s, x) => s + Number(x.importe), 0)] as const), [filas]);

  const [exportando, setExportando] = useState(false);
  const exportar = async () => {
    setExportando(true);
    try {
      const dmy = (d: string) => d.split("-").reverse().join("/");
      const s = sucursales.find((x) => x.id === sucursal);
      const wb = await libroGastos(filas.map((x) => ({
        fecha: fechaMx(x.fecha), sucursal: x.sucursales ? `${x.sucursales.codigo} - ${x.sucursales.nombre}` : "", categoria: x.categoria, concepto: x.concepto,
        proveedor: x.proveedor, forma: x.forma, importe: x.importe, con_factura: x.con_factura, factura_folio: x.factura_folio,
        registro: x.usuario_id ? nombres[x.usuario_id] ?? "" : "", corte: x.corte_id ? "Cerrado" : "En curso",
      })), {
        periodo: `Del ${dmy(desde || "—")} al ${dmy(hasta || "—")}${categoria ? ` · ${categoria}` : ""}${forma ? ` · ${FORMAS_PAGO[forma] ?? forma}` : ""}`,
        sucursal: s ? `${s.codigo} - ${s.nombre}` : "Todas las sucursales", formas: FORMAS_PAGO,
      });
      await descargarLibro(wb, `gastos${s ? `-${s.codigo}` : ""}-${desde}-a-${hasta}.xlsx`);
    } catch (e) { setMsg(mensajeError(e)); } finally { setExportando(false); }
  };

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold">Gastos</h1>
        <div className="flex gap-2 flex-wrap">
          <button className="px-4 py-2 rounded border border-[var(--borde)]" disabled={!filas.length || exportando} onClick={exportar}>{exportando ? "Exportando…" : "Exportar a Excel"}</button>
          <button className="btn-primario" disabled={!mias.length} onClick={() => setRegistrando(true)}>+ Registrar gasto</button>
        </div>
      </div>
      {msg && <div role="alert" className="rounded px-4 py-2 bg-amber-100 text-amber-900">{msg}</div>}
      {ok && <div role="status" className="rounded px-4 py-2 bg-emerald-100 text-emerald-900">{ok}</div>}
      {registrando && (
        <GastoDialogo sucursales={mias} sucursal={sucursal || predeterminada || undefined} formaInicial="transferencia" onCerrar={() => setRegistrando(false)}
          onGuardado={async () => { setRegistrando(false); setOk("Gasto registrado."); await cargar(); }} />
      )}
      {editando && (
        <GastoDialogo sucursales={mias} editarId={editando} onCerrar={() => setEditando(null)}
          onGuardado={async () => { setEditando(null); setOk("Gasto corregido."); await cargar(); }} />
      )}

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr_1fr_1fr] items-end text-sm">
        <label>Buscar<input className="campo" placeholder="Concepto o proveedor" value={texto} onChange={(e) => setTexto(e.target.value)} /></label>
        <label>Sucursal
          <select className="campo" value={sucursal} onChange={(e) => setSucursal(e.target.value)}>
            <option value="">Todas</option>{sucursales.map((s) => <option key={s.id} value={s.id}>{s.codigo} - {s.nombre}</option>)}
          </select>
        </label>
        <label>Desde<input type="date" className="campo" value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta<input type="date" className="campo" value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
        <label>Categoría
          <select className="campo" value={categoria} onChange={(e) => setCategoria(e.target.value)}>
            <option value="">Todas</option>
            {GRUPOS_GASTO.map((g) => <optgroup key={g.grupo} label={g.grupo}>{g.categorias.map((c) => <option key={c}>{c}</option>)}</optgroup>)}
          </select>
        </label>
        <label>Factura
          <select className="campo" value={factura} onChange={(e) => setFactura(e.target.value as typeof factura)}>
            <option value="">Todos</option><option value="si">Con factura</option><option value="no">Sin factura</option>
          </select>
        </label>
        <label>Forma de pago
          <select className="campo" value={forma} onChange={(e) => setForma(e.target.value)}>
            <option value="">Todas</option>{FORMAS_GASTO.map((f) => <option key={f} value={f}>{FORMAS_PAGO[f]}</option>)}
          </select>
        </label>
      </section>

      <div className="grid gap-4 lg:grid-cols-[1fr_320px] items-start">
        <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] overflow-x-auto">
          <table className="w-full text-sm min-w-[820px]">
            <thead style={{ color: "var(--acento)" }}>
              <tr className="text-left border-b border-[var(--borde)]">
                <th className="p-2 font-normal">Fecha</th><th className="pr-3 font-normal">Sucursal</th><th className="pr-3 font-normal">Categoría</th>
                <th className="pr-3 font-normal">Concepto</th><th className="pr-3 font-normal">Forma</th>
                <th className="pr-3 font-normal text-right">Importe</th><th className="pr-2 font-normal">Registró</th><th className="pr-2" />
              </tr>
            </thead>
            <tbody>
            {cargando && !filas.length && <EsqueletoFilas columnas={8} />}
              {filas.map((x, i) => (
                <tr key={x.id} className="border-b border-[var(--borde)] align-top" style={{ background: i % 2 ? undefined : "#f7f9fb" }}>
                  <td className="p-2 whitespace-nowrap">{fechaMx(x.fecha)}</td>
                  <td className="pr-3 py-2 whitespace-nowrap">{x.sucursales?.codigo ?? ""}</td>
                  <td className="pr-3 py-2 whitespace-nowrap">{x.categoria ?? "—"}</td>
                  <td className="pr-3 py-2">{x.concepto}{x.proveedor && <div className="text-xs text-[var(--tenue)]">{x.proveedor}</div>}
                    {x.con_factura && <div className="text-xs text-emerald-700" title={x.factura_folio ?? undefined}>✓ Con factura{x.factura_folio ? ` · ${x.factura_folio.slice(0, 8)}…` : ""}</div>}</td>
                  <td className="pr-3 py-2 whitespace-nowrap">{FORMAS_PAGO[x.forma] ?? x.forma}</td>
                  <td className="pr-3 py-2 text-right whitespace-nowrap">{$(x.importe)}</td>
                  <td className="pr-2 py-2">{x.usuario_id ? nombres[x.usuario_id] ?? "" : ""}
                    {!x.corte_id && <div className="text-xs text-[var(--tenue)]">Corte en curso</div>}</td>
                  <td className="pr-2 py-2 text-right">{mias.some((m) => m.id === x.sucursal_id) &&
                    <button className="underline text-xs" onClick={() => setEditando(x.id)} title={x.corte_id ? "Ya está en un corte cerrado: solo se corrigen categoría, concepto, proveedor y factura" : undefined}>Editar</button>}</td>
                </tr>
              ))}
              {!cargando && filas.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-[var(--tenue)]">No hay gastos con esos filtros.</td></tr>}
            </tbody>
          </table>
        </section>

        <aside className="bg-[var(--panel)] rounded-md border border-[var(--borde)] p-4 text-sm flex flex-col gap-4">
          <div>
            <div className="text-[var(--tenue)]">Total de gastos</div>
            <div className="text-2xl font-semibold">{$(total)}</div>
            <div className="text-xs text-[var(--tenue)]">{filas.length} gasto{filas.length === 1 ? "" : "s"}</div>
            {filas.some((x) => x.con_factura !== undefined) && (
              <div className="mt-2 grid grid-cols-2 gap-1 text-xs">
                <span>Con factura</span><span className="text-right text-emerald-700">{$(filas.filter((x) => x.con_factura).reduce((a, x) => a + Number(x.importe), 0))}</span>
                <span>Sin factura</span><span className="text-right">{$(filas.filter((x) => !x.con_factura).reduce((a, x) => a + Number(x.importe), 0))}</span>
              </div>
            )}
          </div>
          <div>
            <h2 className="font-medium mb-2">Por categoría</h2>
            {[...resumen.grupos, ...(resumen.otras.length ? [{ grupo: "Otras categorías", categorias: resumen.otras, total: resumen.otras.reduce((a, x) => a + x.importe, 0) }] : [])].map((g) => (
              <div key={g.grupo} className="mb-3">
                <div className="flex justify-between px-2 py-1 font-medium rounded" style={{ background: "var(--resalte)" }}><span>{g.grupo}</span><span>{$(g.total)}</span></div>
                {g.categorias.map((c) => (
                  <button key={c.categoria} className={`w-full flex justify-between px-2 py-0.5 text-left hover:underline ${c.importe ? "" : "text-[var(--tenue)]"}`}
                    title="Filtrar por esta categoría" onClick={() => setCategoria(categoria === c.categoria ? "" : c.categoria)}>
                    <span>{c.categoria}</span><span>{c.importe ? $(c.importe) : "—"}</span>
                  </button>
                ))}
              </div>
            ))}
            <div className="flex justify-between px-2 py-1 font-semibold rounded bg-orange-100"><span>Total de gastos</span><span>{$(resumen.total)}</span></div>
          </div>
          <div>
            <h2 className="font-medium mb-1">Por forma de pago</h2>
            {porForma.map(([f, v]) => (
              <div key={f} className="flex justify-between px-2 py-1 odd:bg-[#f4f7f6]"><span>{FORMAS_PAGO[f]}</span><span>{$(v)}</span></div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}
