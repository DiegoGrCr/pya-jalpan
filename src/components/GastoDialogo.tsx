"use client";
/**
 * Captura de un gasto: desde el corte de caja (sucursal fija) y desde Finanzas › Gastos (se elige la sucursal;
 * p. ej. sueldos, rentas o impuestos que se pagan por transferencia desde matriz).
 * Categorías por grupo (fijos / variables) con la explicación de la contadora; forma de pago, fecha (no anterior al
 * último corte cerrado de la sucursal), proveedor y factura. Lo guarda registrar_retiro (tipo «gasto»).
 * Con «editarId» corrige un gasto ya registrado (editar_gasto, 0087): si ya está en un corte cerrado, el importe,
 * la forma de pago y la fecha quedan fijos y solo se corrigen categoría, concepto, proveedor y factura.
 */
import { useEffect, useState } from "react";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { FORMAS_PAGO } from "@/lib/documentoVenta";
import { AYUDA_GASTO, FORMAS_GASTO, GRUPOS_GASTO } from "@/lib/gastos";

export interface SucursalGasto { id: string; codigo: string; nombre: string }

const diaMx = (d: Date | string) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });

interface GastoGuardado {
  id: string; sucursal_id: string; fecha: string; importe: string; categoria: string | null; concepto: string; forma: string;
  proveedor: string | null; con_factura: boolean; factura_folio: string | null; corte_id: string | null;
}

export default function GastoDialogo({ sucursales, sucursal, fijarSucursal, formaInicial = "efectivo", editarId, onCerrar, onGuardado }: {
  sucursales: SucursalGasto[];
  /** Gasto a corregir (en lugar de registrar uno nuevo) */
  editarId?: string;
  sucursal?: string;
  /** En el corte de caja la sucursal es la del corte */
  fijarSucursal?: boolean;
  formaInicial?: string;
  onCerrar: () => void;
  onGuardado: () => void;
}) {
  const [clave] = useState(() => crypto.randomUUID());
  const [suc, setSuc] = useState(sucursal && sucursales.some((s) => s.id === sucursal) ? sucursal : sucursales.length === 1 ? sucursales[0].id : sucursal ?? "");
  const [importe, setImporte] = useState("");
  const [categoria, setCategoria] = useState("");
  const [concepto, setConcepto] = useState("");
  const [forma, setForma] = useState(formaInicial);
  const [fecha, setFecha] = useState(diaMx(new Date()));
  const [proveedor, setProveedor] = useState("");
  const [conFactura, setConFactura] = useState(false);
  const [folio, setFolio] = useState("");
  const [minFecha, setMinFecha] = useState<string | undefined>();
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [original, setOriginal] = useState<GastoGuardado | null>(null);
  const enCorte = !!original?.corte_id;

  // Corregir: se cargan los datos del gasto
  useEffect(() => {
    if (!editarId) return;
    supabase().from("retiros_caja").select("id, sucursal_id, fecha, importe, categoria, concepto, forma, proveedor, con_factura, factura_folio, corte_id")
      .eq("id", editarId).maybeSingle().then(({ data, error }: { data: GastoGuardado | null; error: { message: string } | null }) => {
        if (error || !data) { setError(error?.message ?? "No se encontró el gasto"); return; }
        setOriginal(data); setSuc(data.sucursal_id); setImporte(String(Number(data.importe))); setCategoria(data.categoria ?? "");
        setConcepto(data.concepto); setForma(data.forma); setFecha(diaMx(data.fecha)); setProveedor(data.proveedor ?? "");
        setConFactura(!!data.con_factura); setFolio(data.factura_folio ?? "");
      });
  }, [editarId]);

  // No se puede anotar un gasto con fecha de un corte ya cerrado
  useEffect(() => {
    setMinFecha(undefined);
    if (!suc) return;
    supabase().from("cortes_caja").select("hasta").eq("sucursal_id", suc).order("hasta", { ascending: false }).limit(1)
      .then(({ data }: { data: { hasta: string }[] | null }) => setMinFecha(data?.[0] ? diaMx(data[0].hasta) : undefined));
  }, [suc]);

  const guardar = async () => {
    setTrabajando(true); setError(null);
    try {
      const hoy = diaMx(new Date());
      const p = {
        idempotency_key: clave, sucursal_id: suc, importe, concepto, tipo: "gasto", categoria, forma, proveedor: proveedor.trim() || null,
        ...(conFactura ? { con_factura: true, factura_folio: folio.trim() || null } : {}),
        // fecha anterior: a mediodía de ese día; hoy: la hora actual
        fecha: fecha && fecha !== hoy ? `${fecha}T12:00:00-06:00` : null,
      };
      if (editarId) {
        if (!original) return;
        // la fecha solo se manda si se cambió
        const nueva = fecha !== diaMx(original.fecha) ? (fecha === hoy ? new Date().toISOString() : `${fecha}T12:00:00-06:00`) : null;
        const { error } = await supabase().rpc("editar_gasto", { p: { id: editarId, importe, categoria, concepto, forma, proveedor: proveedor.trim() || null,
          con_factura: conFactura, factura_folio: conFactura ? folio.trim() || null : null, fecha: nueva } });
        if (error) throw /editar_gasto/.test(error.message) ? new Error("Falta ejecutar la migración 20261218000087_editar_gasto_cerrar_ventas.sql en Supabase.") : error;
        onGuardado(); return;
      }
      const { error } = await supabase().rpc("registrar_retiro", { p });
      if (error) throw error;
      onGuardado();
    } catch (e) { setError(mensajeError(e)); } finally { setTrabajando(false); }
  };

  const valido = !!suc && Number(importe) > 0 && !!categoria && !!concepto.trim() && (!editarId || !!original);
  const titulo = editarId ? "Corregir gasto" : "Registrar gasto";
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onClick={onCerrar}>
      <div role="dialog" aria-label={titulo} className="bg-[var(--panel)] rounded-md shadow-lg w-full max-w-md p-5 text-sm max-h-[95vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold">{titulo}</h2>
        {editarId ? <p className="text-[var(--tenue)] mt-1">{!original ? "Cargando…" : enCorte
          ? "Este gasto ya está en un corte cerrado: el importe, la forma de pago y la fecha ya cuadraron la caja y no se cambian. Sí puedes corregir la categoría, el concepto, el proveedor y la factura."
          : "Corrige lo que haga falta. Queda registrado quién lo cambió y cómo estaba."}</p>
        : <p className="text-[var(--tenue)] mt-1">{fijarSucursal
          ? "Algo que se pagó con dinero de la sucursal. Si fue en efectivo, se descuenta del efectivo esperado en caja."
          : "Si fue en efectivo, sale de la caja de la sucursal y se descuenta en su corte de caja. Lo que se paga por transferencia (sueldos, rentas, impuestos…) no mueve la caja."}</p>}
        {error && <div role="alert" className="mt-2 rounded px-3 py-2 bg-amber-100 text-amber-900">{error}</div>}
        <div className="grid gap-3 mt-3 sm:grid-cols-2">
          {!fijarSucursal && !editarId && sucursales.length > 1 && (
            <label className="sm:col-span-2">Sucursal
              <select className="campo" value={suc} onChange={(e) => setSuc(e.target.value)}>
                <option value="">Elige…</option>{sucursales.map((s) => <option key={s.id} value={s.id}>{s.codigo} - {s.nombre}</option>)}
              </select>
            </label>
          )}
          <label>Importe<input className="campo disabled:opacity-60" inputMode="decimal" autoFocus={!editarId} disabled={enCorte} value={importe} onChange={(e) => setImporte(e.target.value)} /></label>
          <label>Categoría
            <select className="campo" value={categoria} onChange={(e) => setCategoria(e.target.value)}>
              <option value="">Elige…</option>
              {GRUPOS_GASTO.map((g) => (
                <optgroup key={g.grupo} label={g.grupo}>{g.categorias.map((c) => <option key={c}>{c}</option>)}</optgroup>
              ))}
            </select>
          </label>
          {AYUDA_GASTO[categoria] && <div className="sm:col-span-2 -mt-1 text-xs rounded px-2 py-1 bg-[var(--resalte)]">{categoria}: {AYUDA_GASTO[categoria]}</div>}
          <label className="sm:col-span-2">Concepto
            <input className="campo" placeholder="p. ej. Flete de material, recibo de luz de noviembre…" value={concepto} onChange={(e) => setConcepto(e.target.value)} /></label>
          <label>Forma de pago
            <select className="campo disabled:opacity-60" value={forma} disabled={enCorte} onChange={(e) => setForma(e.target.value)}>
              {FORMAS_GASTO.map((f) => <option key={f} value={f}>{FORMAS_PAGO[f]}</option>)}
            </select>
          </label>
          <label>Fecha<input type="date" className="campo disabled:opacity-60" disabled={enCorte} value={fecha} min={enCorte ? undefined : minFecha} max={diaMx(new Date())} onChange={(e) => setFecha(e.target.value)} /></label>
          <label className="sm:col-span-2">Proveedor / a quién se pagó (opcional)<input className="campo" value={proveedor} onChange={(e) => setProveedor(e.target.value)} /></label>
          <label className="sm:col-span-2 flex items-center gap-2"><input type="checkbox" checked={conFactura} onChange={(e) => setConFactura(e.target.checked)} />
            Trae factura (para la contadora: gasto deducible)</label>
          {conFactura && <label className="sm:col-span-2">Folio fiscal (UUID) de la factura (opcional)
            <input className="campo uppercase" placeholder="p. ej. 1A2B3C4D-…" value={folio} onChange={(e) => setFolio(e.target.value)} /></label>}
        </div>
        <div className="flex justify-end gap-3 mt-4">
          <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={onCerrar}>Cancelar</button>
          <button className="btn-primario" disabled={trabajando || !valido} onClick={guardar}>{trabajando ? "Guardando…" : editarId ? "Guardar cambios" : "Registrar"}</button>
        </div>
      </div>
    </div>
  );
}
