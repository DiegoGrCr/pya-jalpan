"use client";
/**
 * Ventas › Lista de ventas. Acomodo como en las notas: filtros arriba y tabla con
 * # · Tipo · Fecha · Cliente · Sucursal · Almacén · Vencimiento · Subtotal · Impuestos · Total · Pendiente · Estatus · Detalle.
 * Muestra solo las sucursales del usuario (RLS).
 * Las casillas sirven para agendar un envío con varias notas o para cerrar varias ventas de una vez (0087), p. ej. las
 * de una semana: se eligen una por una, todas las de la página o todas las abiertas con los filtros puestos.
 */
import { confirmar } from "@/lib/dialogos";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { TIPO_VENTA, fmtImporte } from "@/lib/unidades";
import { nombresUsuarios } from "@/lib/documentoVenta";
import EstatusVenta from "@/components/EstatusVenta";
import { EsqueletoFilas } from "@/components/Esqueleto";
import { BotonAccion } from "@/components/Iconos";

interface Fila {
  id: string; serie: string; folio: number; fecha: string; tipo: "contado" | "credito"; estado: "confirmada" | "cancelada";
  subtotal: string; descuento: string; iva: string; ieps: string; total: string; saldo: string; vencimiento: string | null; vendedor_id: string | null;
  sucursales: { codigo: string; nombre: string } | null; almacenes: { nombre: string } | null; clientes: { nombre: string; razon_social: string | null } | null;
  venta_partidas: { cantidad: string; cantidad_entregada: string }[];
  cerrada?: boolean;
}
interface Sucursal { id: string; codigo: string; nombre: string }
/** Lo que se necesita de una venta marcada (puede estar en otra página) */
interface Marca { cerrada: boolean; saldo: number; porEntregar: boolean }
const porEntregar = (f: Pick<Fila, "estado" | "venta_partidas">) =>
  f.estado !== "cancelada" && f.venta_partidas.some((p) => Number(p.cantidad_entregada) < Number(p.cantidad));
const MIGRACION_CERRAR = "Falta ejecutar la migración 20261218000087_editar_gasto_cerrar_ventas.sql en Supabase.";

const POR_PAGINA = 50;
const hoyMx = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }); // AAAA-MM-DD
const haceDias = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }); };
const fechaCorta = (iso: string) => new Date(iso).toLocaleDateString("es-MX", { timeZone: "America/Mexico_City", day: "2-digit", month: "2-digit", year: "numeric" });

export default function ListaVentas() {
  const [filas, setFilas] = useState<Fila[]>([]);
  const [total, setTotal] = useState(0);
  const [vendedores, setVendedores] = useState<Record<string, string>>({});
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [texto, setTexto] = useState("");
  const [desde, setDesde] = useState(haceDias(30));
  const [hasta, setHasta] = useState(hoyMx());
  const [sucursal, setSucursal] = useState("");
  const [estatus, setEstatus] = useState<"" | "abierta" | "pagada_abierta" | "cerrada" | "cancelada" | "pendiente_pago" | "pendiente_entrega">("");
  const [tipo, setTipo] = useState<"" | "contado" | "abono" | "credito">("");
  const [pagina, setPagina] = useState(0);
  const [cargando, setCargando] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [marcadas, setMarcadas] = useState<Map<string, Marca>>(new Map());   // para agendar un envío o cerrar varias
  const [ok, setOk] = useState<string | null>(null);
  const [cerrando, setCerrando] = useState(false);

  useEffect(() => {
    (async () => {
      const { data } = await supabase().from("sucursales").select("id, codigo, nombre").eq("activa", true).order("codigo");
      setSucursales((data ?? []) as Sucursal[]);
    })();
  }, []);

  /** Aplica los filtros de la pantalla a una consulta de ventas. Se regresa dentro de un objeto: una función async que
   *  regresa la consulta tal cual la ejecutaría (es «thenable») y ya no se le podrían agregar filtros. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const filtrar = useCallback(async (q: any) => {
      const sb = supabase();
      // Fechas en hora del centro de México
      if (desde) q = q.gte("fecha", `${desde}T00:00:00-06:00`);
      if (hasta) q = q.lte("fecha", `${hasta}T23:59:59.999-06:00`);
      if (sucursal) q = q.eq("sucursal_id", sucursal);
      if (tipo === "credito") q = q.eq("tipo", "credito");
      if (tipo === "contado") q = q.eq("tipo", "contado").eq("con_abono", false);
      if (tipo === "abono") q = q.eq("tipo", "contado").eq("con_abono", true);
      if (estatus === "abierta") q = q.eq("estado", "confirmada").eq("cerrada", false);
      if (estatus === "pagada_abierta") q = q.eq("estado", "confirmada").eq("cerrada", false).lte("saldo", 0);
      if (estatus === "cerrada") q = q.eq("estado", "confirmada").eq("cerrada", true);
      if (estatus === "cancelada") q = q.eq("estado", "cancelada");
      if (estatus === "pendiente_pago") q = q.eq("estado", "confirmada").gt("saldo", 0);
      const t = texto.trim().replace(/[%,()]/g, "");
      if (t) {
        const folio = /^([A-Za-z]*)\s*-?\s*(\d+)$/.exec(t);
        if (folio) {
          q = q.eq("folio", Number(folio[2]));
          if (folio[1]) q = q.ilike("serie", folio[1]);
        } else {
          const { data: cl } = await sb.from("clientes").select("id").or(`nombre.ilike.%${t}%,razon_social.ilike.%${t}%,rfc.ilike.%${t}%`).limit(200);
          q = q.in("cliente_id", ((cl ?? []) as { id: string }[]).map((c) => c.id).concat("00000000-0000-0000-0000-000000000000"));
        }
      }
      return { q };
  }, [texto, desde, hasta, sucursal, estatus, tipo]);

  const cargar = useCallback(async () => {
    setCargando(true); setMsg(null);
    try {
      const { q } = await filtrar(supabase().from("ventas")
        .select("id, serie, folio, fecha, tipo, estado, subtotal, descuento, iva, ieps, total, saldo, vencimiento, vendedor_id, cerrada, sucursales(codigo, nombre), almacenes(nombre), clientes(nombre, razon_social), venta_partidas(cantidad, cantidad_entregada)", { count: "exact" })
        .order("fecha", { ascending: false }).order("id").range(pagina * POR_PAGINA, pagina * POR_PAGINA + POR_PAGINA - 1));
      const { data, error, count } = await q;
      if (error) {
        if (/cerrada/.test(error.message)) throw new Error("Falta ejecutar la migración 20261118000027_ventas_editables.sql en Supabase.");
        throw error;
      }
      let f = (data ?? []) as unknown as Fila[];
      // Entrega pendiente se calcula con los renglones (filtro sobre la página cargada)
      if (estatus === "pendiente_entrega") f = f.filter(porEntregar);
      setFilas(f);
      setTotal(count ?? 0);
      setVendedores(await nombresUsuarios(f.map((x) => x.vendedor_id ?? "")));
    } catch (e) { setMsg(mensajeError(e)); }
    finally { setCargando(false); }
  }, [filtrar, estatus, pagina]);


  const marca = (f: Fila): Marca => ({ cerrada: !!f.cerrada, saldo: Number(f.saldo), porEntregar: porEntregar(f) });
  const marcar = (f: Fila, si: boolean) => setMarcadas((m) => { const n = new Map(m); if (si) n.set(f.id, marca(f)); else n.delete(f.id); return n; });
  const elegibles = filas.filter((f) => f.estado !== "cancelada");
  const todasPagina = elegibles.length > 0 && elegibles.every((f) => marcadas.has(f.id));
  const porCerrar = [...marcadas.values()].filter((x) => !x.cerrada).length;

  /** Marca todas las ventas abiertas (no cerradas ni canceladas) que cumplen los filtros, en todas las páginas */
  const elegirAbiertas = async () => {
    setMsg(null); setOk(null);
    try {
      let f: Fila[] = [];
      for (let i = 0; ; i += 1000) {   // la base entrega máximo 1,000 por consulta
        const { q } = await filtrar(supabase().from("ventas").select("id, estado, saldo, cerrada, venta_partidas(cantidad, cantidad_entregada)")
          .order("fecha", { ascending: false }).order("id").range(i, i + 999));
        const { data, error } = await q.eq("estado", "confirmada").eq("cerrada", false);
        if (error) throw error;
        f = f.concat((data ?? []) as unknown as Fila[]);
        if ((data ?? []).length < 1000) break;
      }
      if (estatus === "pendiente_entrega") f = f.filter(porEntregar);
      setMarcadas((m) => { const n = new Map(m); for (const x of f) n.set(x.id, marca(x)); return n; });
      setOk(f.length ? `Se eligieron ${f.length} venta${f.length === 1 ? "" : "s"} abierta${f.length === 1 ? "" : "s"} con estos filtros.` : "No hay ventas abiertas con estos filtros.");
    } catch (e) { setMsg(mensajeError(e)); }
  };

  const cerrarElegidas = async () => {
    const abiertas = [...marcadas.entries()].filter(([, x]) => !x.cerrada);
    const conSaldo = abiertas.filter(([, x]) => x.saldo > 0).length, sinEntregar = abiertas.filter(([, x]) => x.porEntregar).length;
    if (!(await confirmar([`¿Cerrar ${abiertas.length} venta${abiertas.length === 1 ? "" : "s"}?`, "Ya no se podrán editar (solo cancelar). Siguen pudiendo recibir pagos, entregas y devoluciones.",
      conSaldo ? `${conSaldo} todavía tiene${conSaldo === 1 ? "" : "n"} saldo pendiente.` : "", sinEntregar ? `${sinEntregar} tiene${sinEntregar === 1 ? "" : "n"} material por entregar.` : ""].filter(Boolean).join("\n"), { aceptar: "Cerrar ventas" }))) return;
    setCerrando(true); setMsg(null); setOk(null);
    try {
      const ids = abiertas.map(([id]) => id), t = { cerradas: 0, ya_cerradas: 0, canceladas: 0, sin_permiso: 0 };
      for (let i = 0; i < ids.length; i += 500) {
        const { data, error } = await supabase().rpc("cerrar_ventas", { p: { venta_ids: ids.slice(i, i + 500) } });
        if (error) throw /cerrar_ventas/.test(error.message) ? new Error(MIGRACION_CERRAR) : error;
        for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += Number((data as typeof t)[k] ?? 0);
      }
      setOk([`Se cerraron ${t.cerradas} venta${t.cerradas === 1 ? "" : "s"}.`, t.ya_cerradas ? `${t.ya_cerradas} ya estaban cerradas.` : "",
        t.canceladas ? `${t.canceladas} estaban canceladas.` : "", t.sin_permiso ? `${t.sin_permiso} son de sucursales que no tienes asignadas y no se cerraron.` : ""].filter(Boolean).join(" "));
      setMarcadas(new Map());
      await cargar();
    } catch (e) { setMsg(mensajeError(e)); } finally { setCerrando(false); }
  };

  useEffect(() => { const h = setTimeout(cargar, 250); return () => clearTimeout(h); }, [cargar]);
  useEffect(() => { setPagina(0); }, [texto, desde, hasta, sucursal, estatus, tipo]);

  const suma = (k: "total" | "saldo") => filas.filter((f) => f.estado === "confirmada").reduce((s, f) => s + Number(f[k]), 0);

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold">Lista de ventas</h1>
        <div className="flex gap-2 items-center flex-wrap">
          {marcadas.size > 0 && <>
            <button className="text-sm underline" onClick={() => setMarcadas(new Map())}>Quitar selección ({marcadas.size})</button>
            {porCerrar > 0 && <button className="px-3 py-2 rounded border border-[var(--acento)] text-[var(--acento)] text-sm disabled:opacity-50" disabled={cerrando} onClick={cerrarElegidas}>
              {cerrando ? "Cerrando…" : `Cerrar ${porCerrar} venta${porCerrar === 1 ? "" : "s"}`}</button>}
            <Link href={`/agenda?nuevo=1&ventas=${[...marcadas.keys()].join(",")}`} className="px-3 py-2 rounded border border-[var(--acento)] text-[var(--acento)] text-sm">
              Agendar envío con {marcadas.size} nota{marcadas.size === 1 ? "" : "s"}</Link></>}
          <Link href="/ventas/capturar" className="btn-primario">+ Capturar venta</Link>
        </div>
      </div>
      {msg && <div role="alert" className="rounded px-4 py-2 bg-amber-100 text-amber-900">{msg}</div>}
      {ok && <div role="status" className="rounded px-4 py-2 bg-emerald-100 text-emerald-900">{ok}</div>}

      <section className="filtros bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end text-sm">
        <label className="lg:col-span-2">Buscar
          <input className="campo" placeholder="Folio (p. ej. PV120) o cliente / RFC" value={texto} onChange={(e) => setTexto(e.target.value)} />
        </label>
        <label>Desde<input type="date" className="campo" value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
        <label>Hasta<input type="date" className="campo" value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
        <label className="max-sm:col-span-2">Sucursal
          <select className="campo" value={sucursal} onChange={(e) => setSucursal(e.target.value)}>
            <option value="">Todas</option>{sucursales.map((s) => <option key={s.id} value={s.id}>{s.codigo} - {s.nombre}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2 max-sm:col-span-2">
          <label>Estatus
            <select className="campo" value={estatus} onChange={(e) => setEstatus(e.target.value as typeof estatus)}>
              <option value="">Todas</option><option value="abierta">Abiertas</option><option value="pagada_abierta">Pagadas sin cerrar</option>
              <option value="cerrada">Cerradas</option><option value="pendiente_pago">Por cobrar (con saldo)</option>
              <option value="pendiente_entrega">Por entregar</option><option value="cancelada">Canceladas</option>
            </select>
          </label>
          <label>Tipo
            <select className="campo" value={tipo} onChange={(e) => setTipo(e.target.value as typeof tipo)}>
              <option value="">Todas</option>{(["contado", "abono"] as const).map((k) => <option key={k} value={k}>{TIPO_VENTA[k].largo}</option>)}
            </select>
          </label>
        </div>
      </section>

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] overflow-x-auto">
        <table className="w-full text-sm md:min-w-[900px] max-md:[&_td]:pr-1.5 max-md:[&_th]:pr-1.5 max-md:[&_td]:text-[13px]">
          <thead style={{ color: "var(--acento)" }}>
            <tr className="text-left border-b border-[var(--borde)]">
              <th className="pl-2 w-6"><input type="checkbox" title="Elegir todas las de esta página" aria-label="Elegir todas las ventas de esta página" checked={todasPagina}
                disabled={!elegibles.length} onChange={(e) => { for (const f of elegibles) marcar(f, e.target.checked); }} /></th><th className="p-2 font-normal">#</th><th className="pr-3 font-normal hidden md:table-cell">Fecha</th>
              <th className="pr-3 font-normal">Cliente</th><th className="pr-3 font-normal hidden md:table-cell">Sucursal · almacén</th>
              <th className="pr-3 font-normal hidden lg:table-cell">Capturó</th>
              <th className="pr-3 font-normal text-right">Total</th><th className="pr-3 font-normal text-right hidden md:table-cell">Pendiente</th><th className="pr-3 font-normal hidden md:table-cell">Vence</th>
              <th className="pr-3 font-normal">Estatus</th><th className="pr-2 font-normal text-center hidden md:table-cell">Detalle</th>
            </tr>
          </thead>
          <tbody>
            {cargando && !filas.length && <EsqueletoFilas columnas={10} />}
            {filas.map((f, i) => {
              const cancelada = f.estado === "cancelada";
              const sinEntregar = porEntregar(f);
              const debe = !cancelada && Number(f.saldo) > 0, impuestos = Number(f.iva) + Number(f.ieps);
              const vencida = debe && !!f.vencimiento && f.vencimiento < hoyMx();
              return (
                <tr key={f.id} className="border-b border-[var(--borde)]" style={{ background: i % 2 ? "transparent" : "var(--cebra)", opacity: cancelada ? 0.6 : 1 }}>
                  <td className="pl-2">{!cancelada && <input type="checkbox" title="Elegir (para cerrar o agendar un envío)" aria-label={`Elegir ${f.serie} ${f.folio}`} checked={marcadas.has(f.id)}
                    onChange={(e) => marcar(f, e.target.checked)} />}</td>
                  <td className="p-2 whitespace-nowrap"><Link className="underline" href={`/ventas/${f.id}`}>{f.serie} {f.folio}</Link>
                    <div className="md:hidden text-xs text-[var(--tenue)]">{fechaCorta(f.fecha)}</div></td>
                  <td className="pr-3 whitespace-nowrap hidden md:table-cell">{fechaCorta(f.fecha)}</td>
                  <td className="pr-3">{f.clientes?.razon_social || f.clientes?.nombre}</td>
                  <td className="pr-3 hidden md:table-cell" title={f.sucursales?.nombre}>{[f.sucursales?.codigo, f.almacenes?.nombre].filter(Boolean).join(" · ")}</td>
                  <td className="pr-3 hidden lg:table-cell"><div className="truncate max-w-44" title={f.vendedor_id ? vendedores[f.vendedor_id] ?? "" : ""}>{f.vendedor_id ? vendedores[f.vendedor_id] ?? "" : ""}</div></td>
                  <td className="pr-3 text-right whitespace-nowrap">${fmtImporte(f.total)}
                    {impuestos > 0 && <div className="text-xs text-[var(--tenue)]">IVA ${fmtImporte(impuestos)}</div>}
                    {debe && <div className="md:hidden text-xs font-medium">Debe ${fmtImporte(f.saldo)}</div>}</td>
                  <td className="pr-3 text-right whitespace-nowrap hidden md:table-cell">{debe ? <b className="font-semibold">${fmtImporte(f.saldo)}</b> : <span className="text-[var(--tenue)]">—</span>}</td>
                  <td className={`pr-3 whitespace-nowrap hidden md:table-cell ${vencida ? "text-[var(--peligro)]" : ""}`} title={vencida ? "Ya se venció" : undefined}>{debe && f.vencimiento ? fechaCorta(`${f.vencimiento}T12:00:00`) : <span className="text-[var(--tenue)]">—</span>}</td>
                  <td className="pr-3"><EstatusVenta estado={f.estado} saldo={f.saldo} cerrada={f.cerrada} porEntregar={sinEntregar} /></td>
                  <td className="pr-2 text-center hidden md:table-cell">
                    <BotonAccion tipo="abrir" titulo={`Ver detalle de ${f.serie} ${f.folio}`} href={`/ventas/${f.id}`} />
                  </td>
                </tr>
              );
            })}
            {!cargando && filas.length === 0 && (
              <tr><td colSpan={10} className="p-6 text-center text-[var(--tenue)]">No hay ventas con esos filtros.</td></tr>
            )}
          </tbody>
        </table>
      </section>

      <div className="flex justify-between items-center flex-wrap gap-3 text-sm">
        <span className="text-[var(--tenue)]">
          {cargando ? "Cargando…" : `${total} venta${total === 1 ? "" : "s"}`}
          {!cargando && filas.length > 0 && <> · En esta página (sin canceladas): total ${fmtImporte(suma("total"))}, pendiente ${fmtImporte(suma("saldo"))}</>}
          {!cargando && total > 0 && estatus !== "cerrada" && estatus !== "cancelada" && <> · <button className="underline text-[var(--acento)]" onClick={elegirAbiertas}>
            Elegir todas las abiertas con estos filtros</button></>}
        </span>
        {total > POR_PAGINA && (
          <div className="flex gap-3 items-center">
            <button className="underline disabled:opacity-40" disabled={pagina === 0} onClick={() => setPagina((p) => p - 1)}>← Anterior</button>
            <span>Página {pagina + 1} de {Math.ceil(total / POR_PAGINA)}</span>
            <button className="underline disabled:opacity-40" disabled={(pagina + 1) * POR_PAGINA >= total} onClick={() => setPagina((p) => p + 1)}>Siguiente →</button>
          </div>
        )}
      </div>
    </div>
  );
}
