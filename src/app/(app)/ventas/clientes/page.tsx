"use client";
/**
 * Ventas › Clientes: nombre, contacto, saldo por cobrar, monto de la última compra, remisiones con deuda (enlaces),
 * total abonado e historial de abonos por remisión (se despliega). Alta de cliente.
 */
import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { fmtImporte } from "@/lib/unidades";
import { FORMAS_PAGO, fechaMx } from "@/lib/documentoVenta";
import { EsqueletoFilas } from "@/components/Esqueleto";
import { BotonAccion } from "@/components/Iconos";

interface Fila {
  id: string; nombre: string; razon_social: string | null; rfc: string | null; telefono: string | null; correo_facturas: string | null;
  saldo_a_favor: string; por_cobrar: string; ventas_con_saldo: number; ultima_compra: string | null; total_filas: number;
}
interface Remision { id: string; serie: string; folio: number; fecha: string; total: number; pagado: number; saldo: number; vencimiento: string | null;
  abonos: { fecha: string; forma: string; importe: number; referencia: string | null }[] }
interface Detalle { ultima_total: number | null; ultima_fecha: string | null; abonado: number; remisiones: Remision[] }
const POR_PAGINA = 50;
const $ = (n: number | string) => `$${fmtImporte(Number(n))}`;
const corta = (iso: string) => new Date(iso).toLocaleDateString("es-MX", { timeZone: "America/Mexico_City" });
const RFC_VALIDO = /^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/;

export default function Clientes() {
  const [filas, setFilas] = useState<Fila[]>([]);
  const [total, setTotal] = useState(0);
  const [texto, setTexto] = useState("");
  const [filtro, setFiltro] = useState<"" | "debe" | "favor">("");
  const [pagina, setPagina] = useState(0);
  const [cargando, setCargando] = useState(true);
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [nuevo, setNuevo] = useState<{ nombre: string; rfc: string; telefono: string; correo: string } | null>(null);
  const [detalle, setDetalle] = useState<Record<string, Detalle>>({});   // 0066; vacío si falta la migración
  const [abierto, setAbierto] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const { data, error } = await supabase().rpc("clientes_cartera", { p: { texto, filtro, limite: POR_PAGINA, desplazamiento: pagina * POR_PAGINA } });
      if (error) {
        if (/clientes_cartera/.test(error.message)) throw new Error("Falta ejecutar la migración 20261118000038_cartera_devoluciones.sql en Supabase.");
        throw error;
      }
      const d = (data ?? []) as Fila[];
      setFilas(d); setTotal(d[0]?.total_filas ?? 0);
      if (d.length) {
        const det = await supabase().rpc("clientes_detalle_cartera", { p_ids: d.map((x) => x.id) });
        setDetalle(det.error ? {} : Object.fromEntries(((det.data ?? []) as (Detalle & { cliente_id: string })[]).map((x) => [x.cliente_id, x])));
      }
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setCargando(false); }
  }, [texto, filtro, pagina]);
  useEffect(() => { const h = setTimeout(cargar, 250); return () => clearTimeout(h); }, [cargar]);
  useEffect(() => { setPagina(0); }, [texto, filtro]);
  // Desde el menú ＋ «Cliente» (?nuevo=1): abre el alta
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).get("nuevo")) return;
    window.history.replaceState(null, "", window.location.pathname);
    setNuevo({ nombre: "", rfc: "", telefono: "", correo: "" });
  }, []);

  const crear = async () => {
    if (!nuevo) return;
    const nombre = nuevo.nombre.trim(), rfc = nuevo.rfc.trim().toUpperCase();
    if (!nombre) { setMsg({ tipo: "error", texto: "Escribe el nombre del cliente." }); return; }
    if (rfc && !RFC_VALIDO.test(rfc)) { setMsg({ tipo: "error", texto: "El RFC no es válido (12 o 13 caracteres)." }); return; }
    const { data, error } = await supabase().from("clientes")
      .insert({ nombre, rfc: rfc || null, telefono: nuevo.telefono.trim() || null, correo_facturas: nuevo.correo.trim() || null }).select("id").single();
    if (error) { setMsg({ tipo: "error", texto: mensajeError(error) }); return; }
    window.location.href = `/ventas/clientes/${(data as { id: string }).id}`;
  };

  const sumaFavor = filas.reduce((s, f) => s + Number(f.saldo_a_favor), 0);
  const sumaDebe = filas.reduce((s, f) => s + Number(f.por_cobrar), 0);

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold">Clientes</h1>
        <button className="btn-primario" onClick={() => setNuevo(nuevo ? null : { nombre: "", rfc: "", telefono: "", correo: "" })}>+ Nuevo cliente</button>
      </div>
      {msg && <div role="alert" className={`rounded px-4 py-2 ${msg.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{msg.texto}</div>}

      {nuevo && (
        <section className="filtros bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1.5fr_auto] items-end text-sm">
          <label>Nombre *<input className="campo" autoFocus value={nuevo.nombre} onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} /></label>
          <label>RFC<input className="campo" value={nuevo.rfc} onChange={(e) => setNuevo({ ...nuevo, rfc: e.target.value.toUpperCase() })} /></label>
          <label>Teléfono<input className="campo" inputMode="tel" value={nuevo.telefono} onChange={(e) => setNuevo({ ...nuevo, telefono: e.target.value })} /></label>
          <label>Correo<input className="campo" type="email" value={nuevo.correo} onChange={(e) => setNuevo({ ...nuevo, correo: e.target.value })} /></label>
          <div className="flex gap-3"><button className="underline" onClick={() => setNuevo(null)}>Cancelar</button><button className="btn-primario" onClick={crear}>Dar de alta</button></div>
        </section>
      )}

      <section className="filtros bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 grid gap-3 sm:grid-cols-[2fr_1fr] items-end text-sm">
        <label>Buscar<input className="campo" placeholder="Nombre, razón social, RFC o teléfono" value={texto} onChange={(e) => setTexto(e.target.value)} /></label>
        <label>Mostrar
          <select className="campo" value={filtro} onChange={(e) => setFiltro(e.target.value as typeof filtro)}>
            <option value="">Todos</option><option value="debe">Con saldo por cobrar</option><option value="favor">Con saldo a favor</option>
          </select>
        </label>
      </section>

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] overflow-x-auto">
        <table className="w-full text-sm min-w-[980px]">
          <thead style={{ color: "var(--acento)" }}>
            <tr className="text-left border-b border-[var(--borde)]">
              <th className="p-2 font-normal">Nombre</th><th className="pr-3 font-normal">Contacto</th>
              <th className="pr-3 font-normal text-right">Por cobrar</th><th className="pr-3 font-normal text-right">Última compra</th>
              <th className="pr-3 font-normal">Remisiones con deuda</th><th className="pr-3 font-normal text-right">Total abonado</th>
              <th className="pr-2 font-normal text-right">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {cargando && !filas.length && <EsqueletoFilas columnas={7} />}
            {filas.map((f, i) => {
              const d = detalle[f.id];
              const conDeuda = (d?.remisiones ?? []).filter((x) => Number(x.saldo) > 0);
              const conAbonos = (d?.remisiones ?? []).filter((x) => x.abonos.length > 0);
              return (
                <Fragment key={f.id}>
                  <tr className="border-b border-[var(--borde)] align-top" style={{ background: i % 2 ? undefined : "var(--cebra)" }}>
                    <td className="p-2"><Link className="underline" href={`/ventas/clientes/${f.id}`}>{f.razon_social || f.nombre}</Link>
                      {f.razon_social && f.razon_social !== f.nombre && <div className="text-xs text-[var(--tenue)]">{f.nombre}</div>}
                      {Number(f.saldo_a_favor) > 0 && <div className="text-xs text-emerald-700">A favor {$(f.saldo_a_favor)}</div>}</td>
                    <td className="pr-3 py-2">{f.telefono ? <a className="underline" href={`tel:${f.telefono}`}>{f.telefono}</a> : <span className="text-[var(--tenue)]">—</span>}
                      {f.correo_facturas && <div className="text-xs text-[var(--tenue)]">{f.correo_facturas}</div>}</td>
                    <td className={`pr-3 py-2 text-right ${Number(f.por_cobrar) > 0 ? "text-amber-700 font-semibold" : "text-[var(--tenue)]"}`}>
                      {Number(f.por_cobrar) > 0 ? $(f.por_cobrar) : "—"}</td>
                    <td className="pr-3 py-2 text-right">{d?.ultima_total != null ? <>{$(d.ultima_total)}<div className="text-xs text-[var(--tenue)]">{d.ultima_fecha ? corta(d.ultima_fecha) : ""}</div></>
                      : f.ultima_compra ? <span className="text-xs">{corta(f.ultima_compra)}</span> : <span className="text-[var(--tenue)]">—</span>}</td>
                    <td className="pr-3 py-2">{conDeuda.length ? (
                      <span className="flex flex-wrap gap-1">{conDeuda.map((x) => (
                        <Link key={x.id} href={`/ventas/${x.id}`} title={`Debe ${$(x.saldo)} de ${$(x.total)}`}
                          className="px-1.5 rounded border border-amber-300 bg-amber-50 text-amber-900 text-xs hover:underline whitespace-nowrap">{x.serie} {x.folio} · {$(x.saldo)}</Link>
                      ))}</span>
                    ) : Number(f.por_cobrar) > 0 ? <span className="text-xs">{f.ventas_con_saldo} remisión(es)</span> : <span className="text-[var(--tenue)]">—</span>}</td>
                    <td className="pr-3 py-2 text-right">{d ? (Number(d.abonado) > 0
                      ? <button className="text-right" aria-expanded={abierto === f.id} onClick={() => setAbierto(abierto === f.id ? null : f.id)}>
                          <span className="font-semibold">{$(d.abonado)}</span>
                          <span className="block text-xs text-[var(--acento)] underline">historial {abierto === f.id ? "▲" : "▼"}</span></button>
                      : <span className="text-[var(--tenue)]">—</span>) : <span className="text-[var(--tenue)]">—</span>}</td>
                    <td className="pr-2 py-1 text-right whitespace-nowrap">
                      <span className="inline-flex gap-1">
                        <BotonAccion tipo="editar" titulo={`Editar ${f.razon_social || f.nombre}`} href={`/ventas/clientes/${f.id}?editar=1`} />
                        <BotonAccion tipo="abrir" titulo={`Ver ficha de ${f.razon_social || f.nombre}`} href={`/ventas/clientes/${f.id}`} />
                      </span>
                    </td>
                  </tr>
                  {abierto === f.id && (
                    <tr className="border-b border-[var(--borde)] bg-[var(--resalte)]/40">
                      <td colSpan={7} className="px-6 py-3">
                        <div className="font-medium mb-2">Historial de abonos por remisión</div>
                        <div className="grid gap-3 md:grid-cols-2">
                          {conAbonos.map((x) => (
                            <div key={x.id} className="rounded border border-[var(--borde)] bg-[var(--panel)] p-2 text-xs">
                              <div className="flex justify-between gap-2 mb-1">
                                <Link className="underline font-semibold text-sm" href={`/ventas/${x.id}`}>{x.serie} {x.folio}</Link>
                                <span>Total {$(x.total)} · {Number(x.saldo) > 0 ? <b className="text-amber-700">debe {$(x.saldo)}</b> : <b className="text-emerald-700">pagada</b>}</span>
                              </div>
                              {x.abonos.map((a, k) => (
                                <div key={k} className="flex justify-between gap-2 py-0.5 border-t border-[var(--borde)]">
                                  <span>{fechaMx(a.fecha)} · {FORMAS_PAGO[a.forma] ?? a.forma}{a.referencia ? ` · ${a.referencia}` : ""}</span>
                                  <span className="text-emerald-700">{$(a.importe)}</span>
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!cargando && filas.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-[var(--tenue)]">No hay clientes con esos filtros.</td></tr>}
          </tbody>
        </table>
      </section>

      <div className="flex justify-between items-center flex-wrap gap-3 text-sm">
        <span className="text-[var(--tenue)]">{cargando ? "Cargando…" : `${total} cliente${total === 1 ? "" : "s"}`}
          {!cargando && filas.length > 0 && <> · En esta página: por cobrar ${fmtImporte(sumaDebe)} · a favor ${fmtImporte(sumaFavor)}</>}</span>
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
