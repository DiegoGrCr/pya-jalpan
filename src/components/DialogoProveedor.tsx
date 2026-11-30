"use client";
/**
 * Diálogo de alta/edición de proveedor (guardar_proveedor, 0047 / 0061); se usa en Proveedores y en la recepción.
 * Un solo dato de contacto (teléfono) y las marcas (líneas) que maneja, en un desplegable con búsqueda
 * donde también se pueden agregar marcas nuevas.
 */
import { useEffect, useMemo, useState } from "react";
import { supabase, mensajeError } from "@/lib/supabase/client";

export interface Proveedor { id: string; nombre: string; rfc: string | null; contacto: string | null; telefono: string | null; correo: string | null; dias_credito: number; activo: boolean }
type Edicion = Omit<Proveedor, "id" | "dias_credito"> & { id?: string; dias_credito: string };
const VACIO: Edicion = { nombre: "", rfc: "", contacto: "", telefono: "", correo: "", dias_credito: "0", activo: true };

/** Diálogo de alta/edición; también se usa desde la recepción de mercancía */
export function DialogoProveedor({ inicial, alCerrar, alGuardar }: { inicial?: Proveedor | null; alCerrar: () => void; alGuardar: (id: string, nombre: string) => void }) {
  // Teléfono: si solo había contacto (p. ej. un número), se pasa al teléfono
  const [e, setE] = useState<Edicion>(inicial ? { ...inicial, telefono: inicial.telefono || inicial.contacto, dias_credito: String(inicial.dias_credito) } : VACIO);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  // Marcas (líneas) que maneja
  const [todas, setTodas] = useState<{ id: string; nombre: string }[] | null>(null);
  const [elegidas, setElegidas] = useState<Set<string>>(new Set());
  const [nuevas, setNuevas] = useState<string[]>([]);
  const [abierto, setAbierto] = useState(false);
  const [busca, setBusca] = useState("");

  useEffect(() => {
    const sb = supabase();
    sb.from("marcas").select("id, nombre").order("nombre").then(({ data }: { data: unknown }) => setTodas((data ?? []) as { id: string; nombre: string }[]));
    if (inicial?.id) sb.from("proveedor_marcas").select("marca_id").eq("proveedor_id", inicial.id)
      .then(({ data, error: err }: { data: unknown; error: unknown }) => { if (!err) setElegidas(new Set(((data ?? []) as { marca_id: string }[]).map((x) => x.marca_id))); });
  }, [inicial?.id]);

  const t = busca.trim().toLowerCase();
  const filtradas = useMemo(() => (todas ?? []).filter((m) => !t || m.nombre.toLowerCase().includes(t)), [todas, t]);
  const existe = !!t && (todas ?? []).some((m) => m.nombre.toLowerCase() === t) || nuevas.some((n) => n.toLowerCase() === t);
  const resumen = [...(todas ?? []).filter((m) => elegidas.has(m.id)).map((m) => m.nombre), ...nuevas];

  const guardar = async () => {
    setGuardando(true); setError(null);
    try {
      const { data, error: err } = await supabase().rpc("guardar_proveedor", { p: { ...e, contacto: inicial?.telefono ? e.contacto : null,
        marcas: [...elegidas], marcas_nuevas: nuevas } });
      if (err) {
        if (/guardar_proveedor/.test(err.message)) throw new Error("Falta ejecutar la migración 20261120000047_recepcion_mercancia.sql en Supabase.");
        throw err;
      }
      alGuardar(data.proveedor_id, e.nombre.trim());
    } catch (x) { setError(mensajeError(x)); } finally { setGuardando(false); }
  };
  const campo = (k: keyof Edicion, etiqueta: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label>{etiqueta}<input className="campo" value={String(e[k] ?? "")} onChange={(ev) => setE({ ...e, [k]: ev.target.value })} {...extra} /></label>
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onClick={alCerrar}>
      <div role="dialog" aria-label="Proveedor" className="bg-[var(--panel)] rounded-md shadow-lg w-full max-w-lg p-5 text-sm max-h-[92vh] overflow-y-auto" onClick={(ev) => ev.stopPropagation()}>
        <h2 className="text-lg font-semibold">{e.id ? "Editar proveedor" : "Nuevo proveedor"}</h2>
        {error && <div role="alert" className="mt-2 rounded px-3 py-2 bg-amber-100 text-amber-900">{error}</div>}
        <div className="grid gap-3 mt-3 sm:grid-cols-2">
          <div className="sm:col-span-2">{campo("nombre", "Nombre", { autoFocus: true })}</div>
          {campo("rfc", "RFC (opcional)", { onChange: (ev) => setE({ ...e, rfc: ev.target.value.toUpperCase() }) })}
          {campo("dias_credito", "Días de crédito", { inputMode: "numeric" })}
          {campo("telefono", "Teléfono", { inputMode: "tel" })}
          {campo("correo", "Correo", { type: "email" })}

          <div className="sm:col-span-2">
            <button type="button" className="w-full flex justify-between items-center px-3 py-2 rounded border border-[var(--borde)] hover:bg-[var(--resalte)]"
              aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
              <span className="text-left">Marcas (líneas) que maneja
                <span className="block text-xs text-[var(--tenue)] truncate max-w-[22rem]">{resumen.length ? resumen.join(", ") : "Ninguna asignada"}</span></span>
              <span className="text-[var(--tenue)]">{resumen.length > 0 && <b className="mr-2 text-[var(--acento)]">{resumen.length}</b>}{abierto ? "▲" : "▼"}</span>
            </button>
            {abierto && (
              <div className="border border-t-0 border-[var(--borde)] rounded-b p-2 flex flex-col gap-2">
                <input className="campo" placeholder="Buscar o escribir una marca nueva…" value={busca} onChange={(ev) => setBusca(ev.target.value)}
                  onKeyDown={(ev) => { if (ev.key === "Enter" && t && !existe) { ev.preventDefault(); setNuevas([...nuevas, busca.trim()]); setBusca(""); } }} />
                {t && !existe && (
                  <button type="button" className="text-left text-[var(--acento)] underline" onClick={() => { setNuevas([...nuevas, busca.trim()]); setBusca(""); }}>
                    + Agregar la marca «{busca.trim()}»</button>
                )}
                <div className="max-h-52 overflow-y-auto grid sm:grid-cols-2 gap-x-3">
                  {nuevas.map((n) => (
                    <label key={`n-${n}`} className="flex items-center gap-2 py-0.5">
                      <input type="checkbox" checked onChange={() => setNuevas(nuevas.filter((x) => x !== n))} />{n} <span className="text-xs text-emerald-700">nueva</span>
                    </label>
                  ))}
                  {todas === null ? <span className="text-[var(--tenue)]">Cargando…</span> : filtradas.map((m) => (
                    <label key={m.id} className="flex items-center gap-2 py-0.5">
                      <input type="checkbox" checked={elegidas.has(m.id)} onChange={(ev) => {
                        const s = new Set(elegidas); if (ev.target.checked) s.add(m.id); else s.delete(m.id); setElegidas(s); }} />{m.nombre}
                    </label>
                  ))}
                  {todas !== null && !filtradas.length && !t && <span className="text-[var(--tenue)]">Todavía no hay marcas: escribe una arriba para agregarla.</span>}
                </div>
              </div>
            )}
          </div>
          {e.id && <label className="sm:col-span-2"><input type="checkbox" checked={e.activo} onChange={(ev) => setE({ ...e, activo: ev.target.checked })} /> Activo</label>}
        </div>
        <div className="flex justify-end gap-3 mt-4">
          <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={alCerrar}>Cancelar</button>
          <button className="btn-primario" disabled={guardando || !e.nombre.trim()} onClick={guardar}>{guardando ? "Guardando…" : "Guardar"}</button>
        </div>
      </div>
    </div>
  );
}
