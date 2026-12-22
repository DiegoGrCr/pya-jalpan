"use client";
/**
 * Inventarios › Hoja de bodega (0086): los productos de cada bodega con su existencia, para que el encargado la
 * mantenga al día como en la hoja de cálculo. Se escribe directo en la celda (flechas y Enter para moverse) y al
 * «Guardar cambios» se registra un ajuste solo por la diferencia (queda en el kardex con quién y cuándo).
 * Ventas, recepciones y traspasos mueven la existencia solos y se ven al instante (tiempo real).
 * Si algo cambia mientras se edita una fila, esa fila no se guarda hasta que el encargado la revise.
 * La suma de todas las bodegas es Existencias › «Todos (vista general)».
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { traerTodo } from "@/lib/supabase/todo";
import { useSoloConsulta, descargarLibro } from "@/lib/rol";
import { sucursalPredeterminada } from "@/lib/usuarios";
import { fechaMx, nombresUsuarios } from "@/lib/documentoVenta";
import { EsqueletoFilas } from "@/components/Esqueleto";
import ProductoBuscador from "@/components/ProductoBuscador";
import { leerExcel } from "@/lib/productos";
import { FilaHoja, baseDe, capturaDeExcel, columnas, errorCaptura, m2De, partes, texto, tipoDe } from "@/lib/hojaBodega";

interface Almacen { id: string; nombre: string; sucursal_id: string; activo: boolean; sucursales: { codigo: string; almacen_predeterminado_id: string | null } | null }
interface Fila extends FilaHoja { existencia: number; apartado: number }
/** Lo que el encargado escribió en una fila y la existencia que veía cuando empezó a editarla */
interface Edicion { a: string; b: string; visto: number }
interface Movimiento { id: number; fecha: string; tipo: string; cantidad: string; saldo: string; usuario_id: string | null; nota: string | null; producto_id: string }

const MIGRACION = "Falta ejecutar la migración 20261218000086_hoja_bodega.sql en Supabase.";
const GUARDADO = "hojaBodega.almacen";
const n = (x: unknown) => Number(x ?? 0);
const igual = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const enCelda = (x: number | null) => (x === null ? "" : String(Math.round(x * 1e6) / 1e6));
const conSigno = (f: FilaHoja, d: number) => `${d > 0 ? "+" : "−"}${texto(f, Math.abs(d))}`;

export default function HojaBodega() {
  const solo = useSoloConsulta();
  const [almacenes, setAlmacenes] = useState<Almacen[]>([]);
  const [almacen, setAlmacen] = useState("");
  const [filas, setFilas] = useState<Fila[]>([]);
  const filasRef = useRef<Fila[]>([]);
  filasRef.current = filas;
  const [ed, setEd] = useState<Record<string, Edicion>>({});
  const [cargando, setCargando] = useState(true);
  const [trabajando, setTrabajando] = useState(false);
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [permiso, setPermiso] = useState(false);
  const [opera, setOpera] = useState(true);
  const [f, setF] = useState({ texto: "", categoria: "", marca: "", mostrar: "" });
  const [confirmar, setConfirmar] = useState<string | null>(null);   // clave de idempotencia del guardado
  const [historial, setHistorial] = useState<{ movs: Movimiento[]; nombres: Record<string, string> } | null>(null);
  const tabla = useRef<HTMLTableSectionElement>(null);
  const archivo = useRef<HTMLInputElement>(null);

  // Almacenes y el de inicio: el último usado, o el de la sucursal predeterminada del usuario, o el de sus sucursales
  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data: { user } } = await sb.auth.getUser();
      const [a, us, pred, pm] = await Promise.all([
        sb.from("almacenes").select("id, nombre, sucursal_id, activo, sucursales!almacenes_sucursal_id_fkey(codigo, almacen_predeterminado_id)").order("nombre"),
        user ? sb.from("usuario_sucursales").select("sucursal_id").eq("user_id", user.id) : Promise.resolve({ data: [] }),
        sucursalPredeterminada(sb, user?.id),
        sb.rpc("tiene_permiso", { p_permiso: "ajustar_inventario" }),
      ]);
      setPermiso(pm.data === true);
      const lista = ((a.data ?? []) as unknown as Almacen[]);
      setAlmacenes(lista);
      const activos = lista.filter((x) => x.activo);
      const mias = new Set(((us.data ?? []) as { sucursal_id: string }[]).map((x) => x.sucursal_id));
      const guardado = typeof window !== "undefined" ? localStorage.getItem(GUARDADO) : null;
      const dePred = activos.filter((x) => x.sucursal_id === pred);
      const elegido = activos.find((x) => x.id === guardado)
        ?? dePred.find((x) => x.sucursales?.almacen_predeterminado_id === x.id) ?? dePred[0]
        ?? activos.find((x) => mias.has(x.sucursal_id)) ?? activos[0];
      setAlmacen(elegido?.id ?? "");
      if (!elegido) setCargando(false);
    })();
  }, []);

  const cargar = useCallback(async (silencioso = false) => {
    if (!almacen) return;
    if (!silencioso) setCargando(true);
    try {
      const { data, error } = await traerTodo<FilaHoja>(() => supabase().rpc("hoja_bodega", { p_almacen: almacen }));
      if (error) throw /hoja_bodega/.test(error.message) ? new Error(MIGRACION) : error;
      setFilas(data.map((x) => ({ ...x, existencia: n(x.existencia), apartado: n(x.apartado) })));
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setCargando(false); }
  }, [almacen]);

  useEffect(() => {
    if (!almacen) return;
    localStorage.setItem(GUARDADO, almacen);
    setEd({}); setHistorial(null); setConfirmar(null); setMsg(null);
    cargar();
    supabase().rpc("opera_almacen", { p_almacen: almacen }).then(({ data, error }: { data: unknown; error: unknown }) => setOpera(error ? true : data === true));
  }, [almacen, cargar]);

  // Tiempo real: cada venta, recepción o traspaso actualiza su fila; si entra un producto nuevo a la bodega, se recarga.
  // Además se recarga al volver a la pestaña y cada 2 minutos por si se perdió la conexión.
  useEffect(() => {
    if (!almacen) return;
    const sb = supabase();
    let espera: ReturnType<typeof setTimeout> | null = null;
    const recargar = () => { if (espera) clearTimeout(espera); espera = setTimeout(() => cargar(true), 800); };
    const ch = sb.channel(`hoja-${almacen}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "existencias", filter: `almacen_id=eq.${almacen}` },
        (p: { new: { producto_id?: string; cantidad?: string | number; apartado?: string | number } }) => {
          const x = p.new;
          if (!x?.producto_id) return;
          if (!filasRef.current.some((y) => y.producto_id === x.producto_id)) { recargar(); return; }
          setFilas((fs) => fs.map((y) => (y.producto_id === x.producto_id ? { ...y, existencia: n(x.cantidad), apartado: n(x.apartado) } : y)));
        })
      .subscribe();
    const alVolver = () => { if (document.visibilityState === "visible") recargar(); };
    document.addEventListener("visibilitychange", alVolver);
    const h = setInterval(() => cargar(true), 120_000);
    return () => { sb.removeChannel(ch); document.removeEventListener("visibilitychange", alVolver); clearInterval(h); if (espera) clearTimeout(espera); };
  }, [almacen, cargar]);

  // Si la existencia cambió en una fila editada pero sin cambio real, se suelta la edición para mostrar lo nuevo
  useEffect(() => {
    setEd((m) => {
      let cambio = false; const r: Record<string, Edicion> = {};
      for (const [id, e] of Object.entries(m)) {
        const fila = filas.find((x) => x.producto_id === id);
        const b = fila ? baseDe(fila, e.a, e.b) : null;
        if (!fila || (b !== null && igual(b, e.visto) && !igual(fila.existencia, e.visto))) { cambio = true; continue; }
        r[id] = e;
      }
      return cambio ? r : m;
    });
  }, [filas]);

  const puede = !solo && permiso && opera;
  const nomAlm = (a?: Almacen) => (a ? `${a.sucursales?.codigo ? `${a.sucursales.codigo} · ` : ""}${a.nombre}` : "");
  const almElegido = almacenes.find((a) => a.id === almacen);

  /** Filas con algo distinto a lo que había; con su error si lo escrito no se puede guardar */
  const cambios = useMemo(() => filas.flatMap((x) => {
    const e = ed[x.producto_id];
    if (!e) return [];
    const b = baseDe(x, e.a, e.b);
    if (b !== null && igual(b, e.visto)) return [];
    return [{ fila: x, e, nuevo: b, error: errorCaptura(x, b) }];
  }), [filas, ed]);
  const conError = cambios.filter((c) => c.error).length;
  const enConflicto = cambios.filter((c) => !igual(c.fila.existencia, c.e.visto)).length;

  // Aviso al cerrar o recargar la página con cambios sin guardar
  useEffect(() => {
    if (!cambios.length) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [cambios.length]);

  const categorias = useMemo(() => {
    const c = new Map<string, number>();
    for (const x of filas) c.set(x.categoria ?? "Sin categoría", (c.get(x.categoria ?? "Sin categoría") ?? 0) + 1);
    return [...c.entries()];
  }, [filas]);
  const marcas = useMemo(() => [...new Set(filas.filter((x) => !f.categoria || (x.categoria ?? "Sin categoría") === f.categoria).map((x) => x.marca ?? "Sin marca"))].sort(), [filas, f.categoria]);
  const idsCambio = useMemo(() => new Set(cambios.map((c) => c.fila.producto_id)), [cambios]);
  const visibles = useMemo(() => {
    const t = f.texto.trim().toLowerCase();
    return filas.filter((x) =>
      (!f.categoria || (x.categoria ?? "Sin categoría") === f.categoria)
      && (!f.marca || (x.marca ?? "Sin marca") === f.marca)
      && (!t || [x.sku, x.nombre, x.formato, x.marca, x.ubicacion].some((v) => (v ?? "").toLowerCase().includes(t)))
      && (f.mostrar === "" || (f.mostrar === "con" && x.existencia > 0) || (f.mostrar === "sin" && x.existencia === 0)
        || (f.mostrar === "negativa" && x.existencia < 0) || (f.mostrar === "cambios" && (idsCambio.has(x.producto_id) || !!ed[x.producto_id]))));
  }, [filas, f, idsCambio, ed]);

  const escribir = (x: Fila, col: "a" | "b", v: string) => setEd((m) => {
    const [pa, pb] = partes(x, x.existencia);
    const previo = m[x.producto_id] ?? { a: enCelda(pa), b: enCelda(pb), visto: x.existencia };
    return { ...m, [x.producto_id]: { ...previo, [col]: v.replace(/[^\d.,-]/g, "") } };
  });
  const soltar = (id: string) => setEd((m) => { const r = { ...m }; delete r[id]; return r; });
  /** El encargado ya vio la existencia nueva: lo que escribió se guarda contra ella */
  const revisado = (x: Fila) => setEd((m) => (m[x.producto_id] ? { ...m, [x.producto_id]: { ...m[x.producto_id], visto: x.existencia } } : m));
  const alSalir = (x: Fila) => {
    const e = ed[x.producto_id];
    if (e) { const b = baseDe(x, e.a, e.b); if (b !== null && igual(b, e.visto) && igual(x.existencia, e.visto)) soltar(x.producto_id); }
  };

  const mover = (i: number, col: number, di: number, dc: number) => {
    const c = col + dc;
    if (c < 0 || c > 1) return false;
    const el = tabla.current?.querySelector<HTMLInputElement>(`[data-celda="${i + di}-${c}"]`)
      ?? (dc === 0 ? tabla.current?.querySelector<HTMLInputElement>(`[data-celda="${i + di}-0"]`) : null);
    if (!el) return false;
    el.focus(); el.select(); return true;
  };
  const teclas = (e: React.KeyboardEvent<HTMLInputElement>, x: Fila, i: number, col: number) => {
    const t = e.currentTarget;
    if (e.key === "ArrowDown" || (e.key === "Enter" && !e.shiftKey)) { if (mover(i, col, 1, 0)) e.preventDefault(); }
    else if (e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey)) { if (mover(i, col, -1, 0)) e.preventDefault(); }
    else if (e.key === "ArrowRight" && t.selectionStart === t.value.length && t.selectionEnd === t.value.length) { if (mover(i, col, 0, 1)) e.preventDefault(); }
    else if (e.key === "ArrowLeft" && t.selectionStart === 0 && t.selectionEnd === 0) { if (mover(i, col, 0, -1)) e.preventDefault(); }
    else if (e.key === "Escape") soltar(x.producto_id);
  };

  const guardar = async () => {
    if (!confirmar) return;
    setTrabajando(true); setMsg(null);
    try {
      const { data, error } = await supabase().rpc("guardar_hoja_bodega", { p: { almacen_id: almacen, idempotency_key: confirmar,
        partidas: cambios.map((c) => ({ producto_id: c.fila.producto_id, contado_base: c.nuevo, visto_base: c.e.visto })) } });
      if (error) throw /guardar_hoja_bodega/.test(error.message) ? new Error(MIGRACION) : error;
      const d = data as { aplicados?: number; serie?: string; folio?: number; repetida?: boolean; sin_cambios?: boolean; conflictos: { producto_id: string }[] };
      const conf = new Set(d.conflictos.map((c) => c.producto_id));
      setEd((m) => Object.fromEntries(Object.entries(m).filter(([id]) => conf.has(id))));
      setConfirmar(null);
      setMsg({ tipo: conf.size ? "error" : "ok", texto: [
        d.repetida ? "Estos cambios ya se habían guardado." : d.sin_cambios ? "No hubo nada que ajustar." : `Se guardaron ${d.aplicados} cambio${d.aplicados === 1 ? "" : "s"} (ajuste ${d.serie} ${d.folio}).`,
        conf.size ? `${conf.size} producto${conf.size === 1 ? "" : "s"} cambiaron mientras editabas (se vendió, recibió o traspasó algo) y no se guardaron: están marcados en amarillo; revísalos y vuelve a guardar.` : "",
      ].filter(Boolean).join(" ") });
      await cargar(true);
      if (historial) await verHistorial();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const agregar = async (ids: string[]) => {
    const { data, error } = await supabase().rpc("hoja_bodega_agregar", { p: { almacen_id: almacen, producto_ids: ids } });
    if (error) throw /hoja_bodega_agregar/.test(error.message) ? new Error(MIGRACION) : error;
    return n((data as { agregados: number }).agregados);
  };

  const quitar = async (x: Fila) => {
    setMsg(null);
    const { error } = await supabase().rpc("hoja_bodega_quitar", { p: { almacen_id: almacen, producto_id: x.producto_id } });
    if (error) { setMsg({ tipo: "error", texto: mensajeError(error) }); return; }
    setFilas((fs) => fs.filter((y) => y.producto_id !== x.producto_id));
    setMsg({ tipo: "ok", texto: `${x.sku} se quitó de la hoja de ${almElegido?.nombre}.` });
  };

  /** Excel con SKU (y si trae, cajas / piezas sueltas / cantidad / kg sueltos): pone los productos en la hoja y deja
   *  las cantidades como cambios sin guardar para revisarlos antes de «Guardar cambios». */
  const importar = async (arch: File) => {
    setTrabajando(true); setMsg(null);
    try {
      const sb = supabase();
      const filasX = (await leerExcel(arch)).flatMap((h) => h.filas).filter((x) => x.crudo?.sku?.trim());
      if (!filasX.length) throw new Error("El archivo no trae una columna SKU con datos.");
      const sku = (t: string) => t.trim().toUpperCase();
      const skus = [...new Set(filasX.map((x) => sku(x.crudo!.sku)))];
      const prods = new Map<string, { id: string; tipo: string }>();
      for (let i = 0; i < skus.length; i += 200) {
        const { data, error } = await sb.from("productos").select("id, sku, tipo").in("sku", skus.slice(i, i + 200));
        if (error) throw error;
        for (const p of (data ?? []) as { id: string; sku: string; tipo: string }[]) prods.set(p.sku.toUpperCase(), p);
      }
      const enHoja = new Set(filasRef.current.map((x) => x.sku.toUpperCase()));
      const nuevos = [...prods.entries()].filter(([s, p]) => p.tipo === "producto" && !enHoja.has(s)).map(([, p]) => p.id);
      let agregados = 0;
      for (let i = 0; i < nuevos.length; i += 500) agregados += await agregar(nuevos.slice(i, i + 500));
      const { data, error } = await traerTodo<FilaHoja>(() => sb.rpc("hoja_bodega", { p_almacen: almacen }));
      if (error) throw error;
      const frescas = data.map((x) => ({ ...x, existencia: n(x.existencia), apartado: n(x.apartado) }));
      setFilas(frescas);
      const porSku = new Map(frescas.map((x) => [x.sku.toUpperCase(), x]));
      const nuevasEd: Record<string, Edicion> = {};
      let iguales = 0;
      for (const x of filasX) {
        const fila = porSku.get(sku(x.crudo!.sku));
        const c = fila ? capturaDeExcel(fila, x.crudo!) : null;
        if (!fila || !c) continue;
        const b = baseDe(fila, c.a, c.b);
        if (b !== null && igual(b, fila.existencia)) { iguales++; delete nuevasEd[fila.producto_id]; continue; }
        nuevasEd[fila.producto_id] = { ...c, visto: fila.existencia };
      }
      setEd((m) => ({ ...m, ...nuevasEd }));
      const noExisten = skus.filter((s) => !prods.has(s));
      const nCant = Object.keys(nuevasEd).length;
      setMsg({ tipo: noExisten.length ? "error" : "ok", texto: [
        `Del archivo: ${agregados} producto${agregados === 1 ? "" : "s"} nuevo${agregados === 1 ? "" : "s"} en la hoja.`,
        nCant ? `${nCant} con cantidad distinta quedaron como cambios sin guardar (en amarillo): revísalos y da «Guardar cambios».` : "",
        iguales ? `${iguales} ya tenían esa cantidad.` : "",
        noExisten.length ? `${noExisten.length} SKU no existen en el sistema: ${noExisten.slice(0, 15).join(", ")}${noExisten.length > 15 ? "…" : ""}.` : "",
      ].filter(Boolean).join(" ") });
      if (nCant) setF((x) => ({ ...x, mostrar: "cambios", categoria: "", marca: "", texto: "" }));
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); if (archivo.current) archivo.current.value = ""; }
  };

  /** Una pestaña por categoría, con las columnas que lee «Importar Excel» (se puede llenar y volver a subir) */
  const exportar = async () => {
    try {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      const grupos = new Map<string, Fila[]>();
      for (const x of filas) { const k = x.categoria ?? "Sin categoría"; grupos.set(k, [...(grupos.get(k) ?? []), x]); }
      for (const [cat, xs] of grupos) {
        const ws = wb.addWorksheet(cat.replace(/[[\]:*?/\\]/g, " ").slice(0, 31));
        ws.columns = [
          { header: "MARCA", key: "marca", width: 14 }, { header: "FORMATO", key: "formato", width: 10 }, { header: "SKU", key: "sku", width: 16 },
          { header: "DESCRIPCIÓN", key: "nombre", width: 34 }, { header: "PIEZAS X CAJA", key: "pzc", width: 10 }, { header: "M² X CAJA", key: "m2c", width: 10 },
          { header: "CAJAS", key: "cajas", width: 8 }, { header: "PIEZAS SUELTAS", key: "piezas", width: 10 }, { header: "UNIDAD", key: "unidad", width: 9 },
          { header: "CANTIDAD", key: "cantidad", width: 10 }, { header: "KG SUELTOS", key: "kg", width: 10 }, { header: "M² TOTAL", key: "m2", width: 10 },
          { header: "APARTADO", key: "apartado", width: 14 },
        ];
        for (const x of xs) {
          const t = tipoDe(x), [a, b] = partes(x, x.existencia);
          ws.addRow({ marca: x.marca ?? "", formato: x.formato ?? "", sku: x.sku, nombre: x.nombre,
            pzc: t === "piso" ? x.piezas_por_caja : "", m2c: t === "piso" ? n(x.m2_por_caja) : "",
            cajas: t === "piso" ? a : "", piezas: t === "piso" ? b : "", unidad: t === "kilo" ? (x.empaque || "BULTO") : t === "unidad" ? x.unidad_base : "",
            cantidad: t === "piso" ? "" : a, kg: t === "kilo" ? b : "", m2: m2De(x, x.existencia) ?? "", apartado: x.apartado ? texto(x, x.apartado) : "" });
        }
        ws.getRow(1).font = { bold: true };
        ws.views = [{ state: "frozen", ySplit: 1 }];
      }
      await descargarLibro(wb, `hoja-${(almElegido?.nombre ?? "bodega").toLowerCase().replace(/\s+/g, "-")}-${new Date().toLocaleDateString("en-CA")}.xlsx`);
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); }
  };

  const verHistorial = async () => {
    try {
      const { data, error } = await supabase().from("movimientos").select("id, fecha, tipo, cantidad, saldo, usuario_id, nota, producto_id")
        .eq("almacen_id", almacen).in("tipo", ["ajuste", "inventario_inicial"]).order("fecha", { ascending: false }).limit(150);
      if (error) throw error;
      const movs = (data ?? []) as Movimiento[];
      setHistorial({ movs, nombres: await nombresUsuarios(movs.map((m) => m.usuario_id ?? "")) });
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); }
  };

  const totalM2 = visibles.reduce((s, x) => s + Math.max(m2De(x, x.existencia) ?? 0, 0), 0);
  const filaDe = (id: string) => filas.find((x) => x.producto_id === id);

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-3 pb-24">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold">Hoja de bodega</h1>
          <p className="text-sm text-[var(--tenue)]">Escribe lo que hay en la bodega y da «Guardar cambios». Las ventas, recepciones y traspasos se descuentan solos.</p>
        </div>
        <div className="flex gap-2 flex-wrap text-sm">
          <button className="px-3 py-2 rounded border border-[var(--acento)] text-[var(--acento)]" onClick={() => (historial ? setHistorial(null) : verHistorial())} disabled={!almacen}>
            {historial ? "Ocultar cambios" : "Cambios recientes"}</button>
          <button className="px-3 py-2 rounded border border-[var(--acento)] text-[var(--acento)]" onClick={exportar} disabled={!filas.length}>Exportar a Excel</button>
          {puede && <label className={`px-3 py-2 rounded border border-[var(--acento)] text-[var(--acento)] cursor-pointer ${trabajando ? "opacity-50 pointer-events-none" : ""}`}>
            Importar Excel<input ref={archivo} type="file" accept=".xlsx" className="hidden" onChange={(e) => { const a = e.target.files?.[0]; if (a) importar(a); }} /></label>}
        </div>
      </div>

      {msg && <div role={msg.tipo === "ok" ? "status" : "alert"} className={`rounded px-4 py-2 text-sm ${msg.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{msg.texto}</div>}
      {!puede && almacen && !cargando && <div className="rounded px-4 py-2 text-sm bg-[var(--resalte)]">
        Solo consulta: para cambiar esta hoja necesitas el permiso de ajustar inventario y tener asignada la sucursal de esta bodega.</div>}

      <section className="filtros bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.3fr_2fr_1fr_1fr] items-end text-sm">
        <label>Bodega
          <select className="campo" value={almacen} disabled={cambios.length > 0} title={cambios.length ? "Guarda o descarta los cambios para cambiar de bodega" : undefined}
            onChange={(e) => setAlmacen(e.target.value)}>
            {almacenes.filter((a) => a.activo || a.id === almacen).map((a) => <option key={a.id} value={a.id}>{nomAlm(a)}</option>)}
          </select>
        </label>
        <label>Buscar<input className="campo" placeholder="SKU, nombre, formato o marca" value={f.texto} onChange={(e) => setF({ ...f, texto: e.target.value })} /></label>
        <label>Marca
          <select className="campo" value={f.marca} onChange={(e) => setF({ ...f, marca: e.target.value })}>
            <option value="">Todas</option>{marcas.map((m) => <option key={m}>{m}</option>)}
          </select>
        </label>
        <label>Mostrar
          <select className="campo" value={f.mostrar} onChange={(e) => setF({ ...f, mostrar: e.target.value })}>
            <option value="">Todos los de la hoja</option><option value="con">Con existencia</option><option value="sin">En cero</option>
            <option value="negativa">En negativo</option><option value="cambios">Con cambios sin guardar</option>
          </select>
        </label>
        {puede && <div className="sm:col-span-2 lg:col-span-4"><ProductoBuscador placeholder="Agregar a la hoja: código, nombre o código de barras…" onElegir={async (p) => {
          setMsg(null);
          if (filas.some((x) => x.producto_id === p.id)) { setF((x) => ({ ...x, texto: p.sku, categoria: "", marca: "", mostrar: "" })); return; }
          try { await agregar([p.id]); await cargar(true); setF((x) => ({ ...x, texto: p.sku, categoria: "", marca: "", mostrar: "" }));
            setMsg({ tipo: "ok", texto: `${p.sku} se agregó a la hoja de ${almElegido?.nombre}. Escribe su cantidad y guarda.` });
          } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); }
        }} /></div>}
      </section>

      {historial && (
        <section className="bg-[var(--panel)] rounded-md border border-[var(--acento)] text-sm">
          <div className="barra-seccion">Cambios recientes en {almElegido?.nombre}</div>
          <div className="max-h-80 overflow-auto">
            <table className="w-full min-w-[720px]">
              <thead className="sticky top-0 bg-[var(--panel)]" style={{ color: "var(--acento)" }}><tr className="text-left border-b border-[var(--borde)]">
                <th className="p-2 font-normal">Fecha</th><th className="font-normal">Producto</th><th className="font-normal text-right pr-3">Antes</th>
                <th className="font-normal text-right pr-3">Después</th><th className="font-normal text-right pr-3">Cambio</th><th className="font-normal">Quién</th><th className="font-normal">Motivo</th></tr></thead>
              <tbody>
                {historial.movs.map((m) => {
                  const x = filaDe(m.producto_id), c = n(m.cantidad), s = n(m.saldo);
                  return (
                    <tr key={m.id} className="border-b border-[var(--borde)]">
                      <td className="p-2 whitespace-nowrap">{fechaMx(m.fecha)}</td>
                      <td>{x ? `${x.sku} - ${x.nombre}` : "—"}</td>
                      <td className="text-right pr-3 whitespace-nowrap">{x ? texto(x, s - c) : s - c}</td>
                      <td className="text-right pr-3 whitespace-nowrap">{x ? texto(x, s) : s}</td>
                      <td className={`text-right pr-3 whitespace-nowrap ${c < 0 ? "text-[var(--peligro)]" : "text-emerald-700"}`}>{x ? conSigno(x, c) : c}</td>
                      <td>{m.usuario_id ? historial.nombres[m.usuario_id] ?? "" : ""}</td>
                      <td className="text-[var(--tenue)]">{m.tipo === "inventario_inicial" ? "Inventario inicial" : m.nota}</td>
                    </tr>
                  );
                })}
                {!historial.movs.length && <tr><td colSpan={7} className="p-4 text-center text-[var(--tenue)]">Todavía no hay cambios en esta bodega.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {categorias.length > 1 && (
        <div className="flex gap-1 flex-wrap text-sm" role="tablist">
          {[["", filas.length] as const, ...categorias].map(([c, k]) => (
            <button key={c || "todas"} role="tab" aria-selected={f.categoria === c}
              className={`px-3 py-1.5 rounded-t border-b-2 ${f.categoria === c ? "border-[var(--acento)] text-[var(--acento)] font-semibold bg-[var(--panel)]" : "border-transparent text-[var(--tenue)]"}`}
              onClick={() => setF({ ...f, categoria: c, marca: "" })}>{c || "Todas"} <span className="text-xs">({k})</span></button>
          ))}
        </div>
      )}

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] overflow-auto max-h-[75vh]">
        <table className="w-full text-sm min-w-[980px]">
          <thead className="sticky top-0 bg-[var(--panel)] z-10" style={{ color: "var(--acento)" }}>
            <tr className="text-left border-b border-[var(--borde)]">
              <th className="p-2 font-normal w-12"></th><th className="font-normal pr-3">SKU</th><th className="font-normal pr-3">Producto</th>
              <th className="font-normal pr-3">Marca</th><th className="font-normal pr-3 text-right">Pz / caja</th><th className="font-normal pr-3 text-right">m² / caja</th>
              <th className="font-normal pr-2">Existencia</th><th className="font-normal pr-3 text-right">m²</th><th className="font-normal pr-3 text-right">Apartado</th>
              <th className="font-normal pr-3 text-right">Cambio</th><th className="w-8" />
            </tr>
          </thead>
          <tbody ref={tabla}>
            {cargando && !filas.length && <EsqueletoFilas columnas={11} />}
            {visibles.map((x, i) => {
              const e = ed[x.producto_id], t = tipoDe(x), [nomA, nomB] = columnas(x);
              const [pa, pb] = partes(x, x.existencia);
              const va = e ? e.a : enCelda(pa), vb = e ? e.b : enCelda(pb);
              const nuevo = e ? baseDe(x, e.a, e.b) : x.existencia;
              const cambia = !!e && nuevo !== null && !igual(nuevo, e.visto);
              const error = cambia ? errorCaptura(x, nuevo) : null;
              const conflicto = !!e && cambia && !igual(x.existencia, e.visto);
              const celda = (col: 0 | 1, v: string, nombre: string) => (
                <label className="flex flex-col text-[10px] text-[var(--tenue)] leading-tight">{nombre}
                  <input data-celda={`${i}-${col}`} className={`campo !py-1 !px-1.5 text-right text-sm text-[var(--texto)] ${t === "unidad" ? "w-24" : "w-16"} ${error ? "!border-[var(--peligro)] !border-solid" : cambia ? "!bg-yellow-100 !border-solid !border-yellow-500" : ""}`}
                    inputMode="decimal" value={v} readOnly={!puede} aria-label={`${nombre} de ${x.sku}`}
                    onFocus={(ev) => ev.currentTarget.select()} onBlur={() => alSalir(x)}
                    onChange={(ev) => escribir(x, col === 0 ? "a" : "b", ev.target.value)} onKeyDown={(ev) => teclas(ev, x, i, col)} />
                </label>
              );
              return (
                <tr key={x.producto_id} className={`border-b border-[var(--borde)] align-top ${conflicto ? "bg-amber-50" : cambia ? "bg-yellow-50" : i % 2 ? "" : "bg-[var(--cebra)]"}`}
                  style={{ opacity: x.activo ? 1 : 0.6 }}>
                  <td className="p-1.5">{x.imagen_url
                    ? <a href={x.imagen_url} target="_blank" rel="noreferrer"><img src={x.imagen_url} alt="" loading="lazy" className="w-10 h-10 object-cover rounded border border-[var(--borde)]" /></a>
                    : <div className="w-10 h-10 rounded border border-dashed border-[var(--borde)]" />}</td>
                  <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap">{x.sku}</td>
                  <td className="py-2 pr-3">{x.nombre}{!x.activo && " (inactivo)"}
                    <div className="text-xs text-[var(--tenue)]">{[x.formato, x.categoria, x.ubicacion && `Ubicación: ${x.ubicacion}`].filter(Boolean).join(" · ")}</div>
                    {conflicto && <div className="text-xs text-amber-800 mt-1">Cambió mientras editabas: tenía {texto(x, e!.visto)} y ahora hay {texto(x, x.existencia)}.{" "}
                      <button className="underline font-semibold" onClick={() => revisado(x)}>Ya lo revisé</button></div>}
                    {error && <div className="text-xs text-[var(--peligro)] mt-1">{error}</div>}
                  </td>
                  <td className="py-2 pr-3">{x.marca ?? "—"}</td>
                  <td className="py-2 pr-3 text-right">{t === "piso" ? x.piezas_por_caja : t === "kilo" ? `${n(x.kg_por_bulto)} kg` : ""}</td>
                  <td className="py-2 pr-3 text-right">{t === "piso" ? n(x.m2_por_caja) : ""}</td>
                  <td className="py-1 pr-2"><div className="flex gap-1">{celda(0, va, nomA)}{nomB && celda(1, vb, nomB)}</div>
                    {cambia && <div className="text-[10px] text-[var(--tenue)] mt-0.5">Antes: {texto(x, e!.visto)}</div>}</td>
                  <td className="py-2 pr-3 text-right whitespace-nowrap">{m2De(x, nuevo ?? x.existencia)?.toLocaleString("es-MX") ?? ""}</td>
                  <td className="py-2 pr-3 text-right whitespace-nowrap">{x.apartado ? texto(x, x.apartado) : ""}</td>
                  <td className={`py-2 pr-3 text-right whitespace-nowrap font-semibold ${!cambia || nuevo === null ? "" : nuevo > e!.visto ? "text-emerald-700" : "text-[var(--peligro)]"}`}>
                    {cambia && nuevo !== null ? conSigno(x, nuevo - e!.visto) : ""}</td>
                  <td className="py-2 pr-2 text-right">
                    {e ? <button className="text-[var(--tenue)]" title="Deshacer lo escrito (Esc)" aria-label={`Deshacer ${x.sku}`} onClick={() => soltar(x.producto_id)}>↺</button>
                      : puede && x.existencia === 0 && x.apartado === 0 && <button className="text-[var(--tenue)] hover:text-[var(--peligro)]" title="Quitar de la hoja de esta bodega"
                        aria-label={`Quitar ${x.sku} de la hoja`} onClick={() => quitar(x)}>✕</button>}
                  </td>
                </tr>
              );
            })}
            {!cargando && !visibles.length && <tr><td colSpan={11} className="p-6 text-center text-[var(--tenue)]">
              {filas.length ? "No hay productos con esos filtros." : "Esta bodega todavía no tiene productos en su hoja. Agrégalos con el buscador o con «Importar Excel»."}</td></tr>}
          </tbody>
        </table>
      </section>
      <div className="text-sm text-[var(--tenue)]">
        {visibles.length} de {filas.length} producto{filas.length === 1 ? "" : "s"}{totalM2 > 0 && ` · ${totalM2.toLocaleString("es-MX", { maximumFractionDigits: 2 })} m² de piso en lo mostrado`}
      </div>

      {cambios.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-30 border-t border-[var(--acento)] bg-[var(--panel)] shadow-lg">
          {confirmar ? (
            <div className="p-3 max-w-5xl mx-auto flex flex-col gap-2 text-sm">
              <div className="font-semibold">Vas a guardar {cambios.length} cambio{cambios.length === 1 ? "" : "s"} en {almElegido?.nombre}:</div>
              <div className="max-h-56 overflow-auto border border-[var(--borde)] rounded">
                <table className="w-full"><tbody>
                  {cambios.map((c) => (
                    <tr key={c.fila.producto_id} className="border-b border-[var(--borde)]">
                      <td className="p-1.5">{c.fila.sku} - {c.fila.nombre}</td>
                      <td className="text-right pr-2 whitespace-nowrap">{texto(c.fila, c.e.visto)} → <b>{c.nuevo !== null ? texto(c.fila, c.nuevo) : "?"}</b></td>
                      <td className={`text-right pr-2 whitespace-nowrap ${c.nuevo !== null && c.nuevo > c.e.visto ? "text-emerald-700" : "text-[var(--peligro)]"}`}>
                        {c.nuevo !== null ? conSigno(c.fila, c.nuevo - c.e.visto) : ""}</td>
                    </tr>
                  ))}
                </tbody></table>
              </div>
              <div className="flex justify-end gap-3 items-center">
                <button className="underline" onClick={() => setConfirmar(null)} disabled={trabajando}>Seguir editando</button>
                <button className="btn-primario" onClick={guardar} disabled={trabajando}>{trabajando ? "Guardando…" : "Confirmar y guardar"}</button>
              </div>
            </div>
          ) : (
            <div className="p-3 max-w-5xl mx-auto flex items-center justify-between gap-3 flex-wrap text-sm">
              <span><b>{cambios.length}</b> cambio{cambios.length === 1 ? "" : "s"} sin guardar
                {conError > 0 && <span className="text-[var(--peligro)]"> · {conError} con error</span>}
                {enConflicto > 0 && <span className="text-amber-800"> · {enConflicto} cambiaron mientras editabas</span>}</span>
              <div className="flex gap-3 items-center">
                <button className="underline" onClick={() => setF({ ...f, mostrar: "cambios", categoria: "", marca: "", texto: "" })}>Ver cambios</button>
                <button className="underline" onClick={() => setEd({})}>Descartar todo</button>
                <button className="btn-primario" disabled={!puede || conError > 0 || enConflicto > 0} onClick={() => setConfirmar(crypto.randomUUID())}
                  title={enConflicto ? "Revisa las filas en amarillo («Ya lo revisé») antes de guardar" : conError ? "Corrige las filas con error" : undefined}>Guardar cambios</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
