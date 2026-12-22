"use client";
/** Formulario de alta/edición de producto (pisos por caja/pieza con precio por m², u otros por unidad). */
import { confirmar } from "@/lib/dialogos";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { mxnPrecio } from "@/lib/unidades";
import { comprimirFoto, quitarFotoProducto, subirFotoProducto } from "@/lib/fotoProducto";
import { PRODUCTO_VACIO, ProductoForm as Datos, UNIDADES, aPayload, esEnvaseKilo, areaFormato, prefijoSku, preciosPiso, validar } from "@/lib/productos";

export default function ProductoForm({ inicial, esNuevo }: { inicial?: Datos; esNuevo: boolean }) {
  const router = useRouter();
  const [f, setF] = useState<Datos>(inicial ?? PRODUCTO_VACIO);
  const [marcas, setMarcas] = useState<string[]>([]);
  const [categorias, setCategorias] = useState<string[]>([]);
  const [manualCaja, setManualCaja] = useState(!!(inicial?.precio_caja));
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [intento, setIntento] = useState(false);
  const [almacenes, setAlmacenes] = useState<{ id: string; nombre: string; suc: string }[]>([]);
  const [ex, setEx] = useState({ almacen: "", cajas: "", sueltas: "", cantidad: "", kgSueltos: "" });
  // Foto: en un producto nuevo se sube al guardarlo; en uno existente, al elegirla
  const [foto, setFoto] = useState<{ blob: Blob; vista: string } | null>(null);
  const [subiendo, setSubiendo] = useState(false);

  const elegirFoto = async (archivo: File | undefined) => {
    if (!archivo) return;
    setMsg(null);
    try {
      const blob = await comprimirFoto(archivo);
      if (esNuevo || !f.id) { setFoto({ blob, vista: URL.createObjectURL(blob) }); return; }
      setSubiendo(true);
      const url = await subirFotoProducto(f.id, blob, f.imagen_url);
      setF((x) => ({ ...x, imagen_url: url }));
      setMsg({ tipo: "ok", texto: "Foto actualizada." });
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setSubiendo(false); }
  };
  const quitarFoto = async () => {
    if (foto) { setFoto(null); return; }
    if (!f.id || !f.imagen_url || !(await confirmar("¿Quitar la foto de este producto?", { aceptar: "Quitar", peligro: true }))) return;
    setSubiendo(true); setMsg(null);
    try { await quitarFotoProducto(f.id, f.imagen_url); setF((x) => ({ ...x, imagen_url: null })); setMsg({ tipo: "ok", texto: "Foto quitada." }); }
    catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setSubiendo(false); }
  };
  const vistaFoto = foto?.vista ?? f.imagen_url ?? null;

  useEffect(() => {
    (async () => {
      const sb = supabase();
      const [m, c, a] = await Promise.all([sb.from("marcas").select("nombre").order("nombre"), sb.from("categorias").select("nombre").order("nombre"),
        sb.from("almacenes").select("id, nombre, activo, sucursales!almacenes_sucursal_id_fkey(codigo)").eq("activo", true).order("nombre")]);
      const al = ((a.data ?? []) as unknown as { id: string; nombre: string; sucursales: { codigo: string } | null }[])
        .map((x) => ({ id: x.id, nombre: x.nombre, suc: x.sucursales?.codigo ?? "" }));
      setAlmacenes(al);
      if (al.length === 1) setEx((e) => ({ ...e, almacen: al[0].id }));
      setMarcas(((m.data ?? []) as { nombre: string }[]).map((x) => x.nombre));
      setCategorias(((c.data ?? []) as { nombre: string }[]).map((x) => x.nombre));
    })();
  }, []);

  const set = <K extends keyof Datos>(k: K, v: Datos[K]) => setF((x) => ({ ...x, [k]: v }));
  const calc = preciosPiso(f.m2_por_caja, f.piezas_por_caja, f.precio_m2, f.formato);
  // Bulto que también se vende por kilo (0071)
  const [kilo, setKilo] = useState(() => f.presentacion === "unidad" && esEnvaseKilo(f.unidad) && f.kg_por_bulto !== "");
  const conKilo = kilo && f.presentacion === "unidad" && esEnvaseKilo(f.unidad);
  const envase = f.unidad.toLowerCase();
  const errores = [...validar(f), ...(conKilo && !f.kg_por_bulto.trim() ? [`Kilos por ${envase}: escribe cuántos kilos trae.`] : [])];

  const guardar = async (otro: boolean) => {
    setIntento(true); setMsg(null);
    if (errores.length) return;
    setGuardando(true);
    try {
      const p = aPayload(manualCaja ? f : { ...f, precio_caja: "", precio_pieza: "" });
      const conExistencia = esNuevo && [ex.cajas, ex.sueltas, ex.cantidad, conKilo ? ex.kgSueltos : ""].some((v) => Number(v) > 0);
      if (conExistencia && !ex.almacen) throw new Error("Elige el almacén de la existencia inicial.");
      let data: { sku: string; producto_id?: string };
      if (conExistencia) {
        // Producto + existencia inicial en una sola operación (todo o nada)
        const r = await supabase().rpc("importar_productos", { p: { idempotency_key: crypto.randomUUID(), almacen_id: ex.almacen,
          filas: [{ fila: 1, ...p, cajas: ex.cajas || null, piezas_sueltas: ex.sueltas || null, cantidad: ex.cantidad || null,
            kg_sueltos: conKilo ? ex.kgSueltos || null : null }] } });
        if (r.error) throw r.error;
        data = { sku: r.data.productos?.[0]?.sku ?? "", producto_id: r.data.productos?.[0]?.producto_id };
      } else {
        const r = await supabase().rpc("guardar_producto", { p });
        if (r.error) throw r.error;
        data = r.data;
      }
      if (foto) {
        // Foto del producto nuevo: el producto ya quedó guardado; si la foto falla se avisa y se puede subir después
        try {
          const id = data.producto_id ?? ((await supabase().from("productos").select("id").eq("sku", data.sku).maybeSingle()).data as { id: string } | null)?.id;
          if (id) await subirFotoProducto(id, foto.blob);
          setFoto(null);
        } catch (e) {
          setMsg({ tipo: "error", texto: `Producto ${data.sku} guardado, pero la foto no se pudo subir: ${mensajeError(e)}` });
          setGuardando(false); return;
        }
      }
      setEx((e) => ({ ...e, cajas: "", sueltas: "", cantidad: "", kgSueltos: "" }));
      if (otro) {
        // Siguiente producto con la misma marca, categoría, formato y tipo
        setF({ ...PRODUCTO_VACIO, marca: f.marca, categoria: f.categoria, formato: f.formato, presentacion: f.presentacion,
          unidad: f.unidad, piezas_por_caja: f.piezas_por_caja, m2_por_caja: f.m2_por_caja, precio_m2: f.precio_m2,
          kg_por_bulto: conKilo ? f.kg_por_bulto : "" });
        setIntento(false);
        setMsg({ tipo: "ok", texto: `Producto ${data.sku} guardado. Captura el siguiente.` });
        if (f.marca && !marcas.includes(f.marca)) setMarcas((m) => [...m, f.marca].sort());
        if (f.categoria && !categorias.includes(f.categoria)) setCategorias((c) => [...c, f.categoria].sort());
      } else {
        router.push(`/compras/productos?guardado=${encodeURIComponent(data.sku)}`);
      }
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); }
    finally { setGuardando(false); }
  };

  /** Elimina si nunca se usó; si ya tiene historial ofrece desactivarlo. */
  const eliminar = async () => {
    if (!f.id || !(await confirmar(`¿Eliminar el producto ${f.sku} · ${f.nombre}?\nNo se puede deshacer.`, { aceptar: "Eliminar", peligro: true }))) return;
    setGuardando(true); setMsg(null);
    try {
      const { error } = await supabase().rpc("eliminar_producto", { p: { id: f.id } });
      if (error) {
        if (/historial|movimientos|documentos|ya se usó/i.test(error.message) && f.activo
            && await confirmar(`¿Desactivar el producto?\n${error.message}`, { aceptar: "Desactivar" })) {
          const r = await supabase().rpc("guardar_producto", { p: { ...aPayload(manualCaja ? f : { ...f, precio_caja: "", precio_pieza: "" }), activo: false } });
          if (r.error) throw r.error;
          router.push(`/compras/productos?guardado=${encodeURIComponent(f.sku)}`);
          return;
        }
        if (/eliminar_producto/.test(error.message)) throw new Error("Falta ejecutar la migración 20261113000017_eliminar_producto.sql en Supabase.");
        throw error;
      }
      router.push(`/compras/productos?eliminado=${encodeURIComponent(f.sku)}`);
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); }
    finally { setGuardando(false); }
  };

  const campo = (k: keyof Datos, etiqueta: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="text-sm">{etiqueta}
      <input className="campo" value={f[k] as string} onChange={(e) => set(k, e.target.value as never)} {...extra} />
    </label>
  );

  return (
    <div className="p-3 sm:p-5 max-w-5xl flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold">{esNuevo ? "Nuevo producto" : `Editar producto ${f.sku}`}</h1>
        <Link href="/compras/productos" className="underline text-sm">← Volver a productos</Link>
      </div>
      {msg && <div role="alert" className={`rounded px-4 py-2 ${msg.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{msg.texto}</div>}

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] p-4 flex flex-col gap-4">
        <div className="flex flex-wrap gap-4 text-sm">
          <span className="font-semibold">Tipo:</span>
          <label><input type="radio" checked={f.presentacion === "piso"} onChange={() => set("presentacion", "piso")} /> Piso / azulejo (por caja y pieza, precio por m²)</label>
          <label><input type="radio" checked={f.presentacion === "unidad"} onChange={() => set("presentacion", "unidad")} /> Otro producto (adhesivo, valvulería, etc.)</label>
          {!esNuevo && <span className="text-xs text-[var(--tenue)] w-full">El tipo y la unidad solo se pueden cambiar mientras el producto no tenga ventas, cotizaciones, apartados ni movimientos de inventario.</span>}
        </div>

        <div className="flex items-center gap-4 text-sm">
          {vistaFoto
            ? <a href={vistaFoto} target="_blank" rel="noreferrer" title="Ver foto completa"><img src={vistaFoto} alt={`Foto de ${f.nombre || "producto"}`} className="w-28 h-28 object-cover rounded border border-[var(--borde)] bg-white" /></a>
            : <div className="w-28 h-28 rounded border border-dashed border-[var(--borde)] flex items-center justify-center text-xs text-[var(--tenue)] text-center px-2">Sin foto</div>}
          <div className="flex flex-col gap-2">
            <span className="font-semibold">Foto del producto</span>
            <span className="text-xs text-[var(--tenue)]">Para reconocerlo en inventario y al vender; no se imprime en las notas.</span>
            <div className="flex gap-2 flex-wrap">
              <label className={`btn-primario cursor-pointer ${subiendo ? "opacity-60 pointer-events-none" : ""}`}>
                {subiendo ? "Subiendo…" : vistaFoto ? "Cambiar foto" : "Subir o tomar foto"}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { elegirFoto(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
              {vistaFoto && <button className="px-3 py-1.5 rounded border border-[var(--borde)]" disabled={subiendo} onClick={quitarFoto}>Quitar</button>}
            </div>
            {foto && <span className="text-xs text-[var(--tenue)]">Se subirá al guardar el producto.</span>}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm lg:col-span-2">Descripción
            <input className="campo" value={f.nombre} onChange={(e) => set("nombre", e.target.value)} placeholder="Ej. Piso Madera Gris (vacío = marca + formato + SKU)" />
          </label>
          <label className="text-sm">Marca
            <input className="campo" list="lista-marcas" value={f.marca} onChange={(e) => set("marca", e.target.value)} placeholder="Ej. Daltile" />
            <datalist id="lista-marcas">{marcas.map((m) => <option key={m} value={m} />)}</datalist>
          </label>
          <label className="text-sm">Categoría
            <input className="campo" list="lista-categorias" value={f.categoria} onChange={(e) => set("categoria", e.target.value)} placeholder="Ej. Pisos" />
            <datalist id="lista-categorias">{categorias.map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          {campo("formato", "Formato", { placeholder: "Ej. 60x60" })}
          <label className="text-sm">SKU
            <input className="campo" value={f.sku} onChange={(e) => set("sku", e.target.value.toUpperCase())}
              placeholder={esNuevo ? `Automático: ${prefijoSku(f.marca, f.categoria, f.formato)}` : ""} />
          </label>
          {campo("codigo_barras", "Código de barras")}
          {f.presentacion === "unidad" && (
            <div className="text-sm lg:col-span-2 flex flex-col gap-1">
              <label><input type="checkbox" checked={f.tipo === "servicio"} onChange={(e) => setF({ ...f, tipo: e.target.checked ? "servicio" : "producto",
                ...(e.target.checked ? {} : { nombre_libre: false, precio_libre: false }) })} /> Servicio o concepto sin inventario (flete, mano de obra, concepto genérico)</label>
              {f.tipo === "servicio" && (<>
                <label className="ml-5"><input type="checkbox" checked={!!f.nombre_libre} onChange={(e) => setF({ ...f, nombre_libre: e.target.checked })} /> Nombre libre: al vender se escribe el nombre del renglón</label>
                <label className="ml-5"><input type="checkbox" checked={!!f.precio_libre} onChange={(e) => setF({ ...f, precio_libre: e.target.checked })} /> Precio libre: al vender se escribe el precio (sin permiso de cambiar precios)</label>
              </>)}
            </div>
          )}
          {f.presentacion === "unidad" && (
            <label className="text-sm">Unidad de venta
              <select className="campo" value={f.unidad} onChange={(e) => set("unidad", e.target.value)}>
                {UNIDADES.map((u) => <option key={u} value={u}>{u}</option>)}
                {!UNIDADES.includes(f.unidad as never) && <option value={f.unidad}>{f.unidad}</option>}
              </select>
            </label>
          )}
        </div>

        {f.presentacion === "piso" ? (
          <>
            <div className="barra-seccion">Caja y precio</div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {campo("piezas_por_caja", "Piezas por caja *", { inputMode: "numeric" })}
              {campo("m2_por_caja", "m² por caja *", { inputMode: "decimal" })}
              {campo("precio_m2", "Precio por m² (sin IVA)", { inputMode: "decimal" })}
              <div className="text-sm">
                <div>Precios de venta</div>
                {calc && !manualCaja ? (
                  <div className="mt-1">
                    Caja: <b>{mxnPrecio(calc.caja)}</b> · Pieza: <b>{mxnPrecio(calc.pieza)}</b>
                    <div className="text-xs text-[var(--tenue)]">Área por pieza: {calc.m2PorPieza.toDecimalPlaces(4).toString()} m² {calc.deFormato ? `(medida ${f.formato.trim()})` : areaFormato(f.formato) ? "(m² por caja ÷ piezas: la medida no cuadra con la caja)" : "(m² por caja ÷ piezas: escribe la medida en el formato, p. ej. 60.5x60.5)"}</div>
                  </div>
                ) : !manualCaja && <div className="mt-1 text-[var(--tenue)]">Se calculan al llenar caja y precio por m².</div>}
                <label className="text-xs block mt-1"><input type="checkbox" checked={manualCaja} onChange={(e) => setManualCaja(e.target.checked)} /> Escribir precio de caja y pieza a mano</label>
              </div>
              {manualCaja && <>{campo("precio_caja", "Precio por caja", { inputMode: "decimal" })}{campo("precio_pieza", "Precio por pieza (vacío = caja ÷ piezas)", { inputMode: "decimal" })}</>}
            </div>
            {(() => {
              // Aviso si el área por pieza no cuadra con el formato (p. ej. 60x60 = 0.36 m²): suele ser un error de captura
              const nominal = areaFormato(f.formato);
              if (!calc || !nominal || nominal.isZero()) return null;
              const dif = calc.deCaja.minus(nominal).abs().div(nominal);
              return dif.gt(0.1) ? (
                <p className="text-xs text-amber-800 bg-amber-50 rounded px-2 py-1">
                  Revisa: con {f.m2_por_caja} m² y {f.piezas_por_caja} piezas, cada pieza mide {calc.deCaja.toDecimalPlaces(4).toString()} m²,
                  pero el formato {f.formato} da {nominal.toDecimalPlaces(4).toString()} m² ({nominal.times(f.piezas_por_caja || 0).toDecimalPlaces(4).toString()} m² por caja).
                  Si son piezas irregulares está bien: la pieza se cobra con m² por caja ÷ piezas.
                </p>
              ) : null;
            })()}
            <p className="text-xs text-[var(--tenue)]">La existencia se lleva en piezas: se vende por caja o por pieza y el sistema descuenta las piezas que correspondan.</p>
          </>
        ) : (
          <>
            <div className="barra-seccion">Precio</div>
            {esEnvaseKilo(f.unidad) && f.tipo !== "servicio" && (
              <label className="text-sm"><input type="checkbox" checked={kilo} onChange={(e) => {
                const on = e.target.checked; setKilo(on);
                // El precio capturado pasa al bulto (y de regreso al quitarlo)
                setF((x) => on ? { ...x, precio_bulto: x.precio_bulto || x.precio, precio: "" }
                               : { ...x, precio: x.precio_bulto || x.precio, precio_bulto: "", kg_por_bulto: "" });
              }} /> El {envase} también se vende por kilo (adhesivos, boquillas)</label>
            )}
            {conKilo ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {campo("kg_por_bulto", `Kilos por ${envase} *`, { inputMode: "decimal", placeholder: "Ej. 5" })}
                  {campo("precio_bulto", `Precio del ${envase} (sin IVA)`, { inputMode: "decimal" })}
                  {campo("precio", "Precio por kilo (sin IVA)", { inputMode: "decimal" })}
                </div>
                <p className="text-xs text-[var(--tenue)]">La existencia se lleva en kilos: se vende por {envase} o por kilo y se ve como «{envase}s + kilos sueltos».</p>
              </>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {campo("precio", `Precio por ${f.unidad} (sin IVA)`, { inputMode: "decimal" })}
              </div>
            )}
          </>
        )}

        <label className="text-sm">Comentarios
          <textarea className="campo h-16" value={f.comentarios} onChange={(e) => set("comentarios", e.target.value)} />
        </label>
        {!esNuevo && <label className="text-sm"><input type="checkbox" checked={f.activo} onChange={(e) => set("activo", e.target.checked)} /> Activo (desmarca para que ya no aparezca al vender)</label>}

        {esNuevo && f.tipo !== "servicio" && (
          <>
            <div className="barra-seccion">Existencia inicial (opcional)</div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-sm">Almacén
                <select className="campo" value={ex.almacen} onChange={(e) => setEx({ ...ex, almacen: e.target.value })}>
                  <option value="">—</option>
                  {almacenes.map((a) => <option key={a.id} value={a.id}>{a.suc ? `${a.suc} · ` : ""}{a.nombre}</option>)}
                </select>
              </label>
              {f.presentacion === "piso" ? (
                <>
                  <label className="text-sm">Cajas<input className="campo" inputMode="numeric" value={ex.cajas} onChange={(e) => setEx({ ...ex, cajas: e.target.value })} /></label>
                  <label className="text-sm">Piezas sueltas<input className="campo" inputMode="numeric" value={ex.sueltas} onChange={(e) => setEx({ ...ex, sueltas: e.target.value })} /></label>
                </>
              ) : (
                conKilo ? (
                  <>
                    <label className="text-sm capitalize">{envase}s<input className="campo" inputMode="numeric" value={ex.cantidad} onChange={(e) => setEx({ ...ex, cantidad: e.target.value })} /></label>
                    <label className="text-sm">Kilos sueltos ({envase} abierto)<input className="campo" inputMode="decimal" value={ex.kgSueltos} onChange={(e) => setEx({ ...ex, kgSueltos: e.target.value })} /></label>
                  </>
                ) : (
                  <label className="text-sm">Cantidad ({f.unidad})<input className="campo" inputMode="decimal" value={ex.cantidad} onChange={(e) => setEx({ ...ex, cantidad: e.target.value })} /></label>
                )
              )}
            </div>
          </>
        )}

        {intento && errores.length > 0 && <ul className="text-sm text-[var(--peligro)]">{errores.map((e) => <li key={e}>{e}</li>)}</ul>}
        <div className="flex justify-between gap-3 flex-wrap items-center">
          <div>
            {!esNuevo && <button className="text-[var(--peligro)] underline" disabled={guardando} onClick={eliminar}>Eliminar producto</button>}
          </div>
          <div className="flex gap-3 flex-wrap items-center">
            {esNuevo && <button className="underline" disabled={guardando} onClick={() => guardar(true)}>Guardar y capturar otro</button>}
            <button className="btn-primario" disabled={guardando} onClick={() => guardar(false)}>{guardando ? "Guardando…" : "Guardar"}</button>
          </div>
        </div>
      </section>
    </div>
  );
}
