"use client";
/**
 * Ventas › Detalle de una venta guardada.
 * Al guardar se llega aquí. Acomodo como en las notas: barra con el folio y "Acciones"
 * (imprimir carta o ticket, PDF, correo, WhatsApp, compartir, facturar, cancelar), pestañas
 * Detalle / Pagos, datos en tres columnas, productos y totales.
 */
import { confirmar } from "@/lib/dialogos";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { fmtCantidad, fmtImporte, fmtPrecio, mxn, nombreConCaja, tipoVentaDe, PLAZO_POR_COBRAR } from "@/lib/unidades";
import { copiarImagen, pdfAPng } from "@/lib/notaImagen";
import EstatusVenta from "@/components/EstatusVenta";
import { FORMAS_PAGO, VentaDoc, archivoDe, cargarVenta, fechaMx, folioDe, generarPdf, pendienteEntrega, resumenTexto, tituloDe } from "@/lib/documentoVenta";
import { EsqueletoFicha } from "@/components/Esqueleto";

type Formato = "carta" | "ticket80" | "ticket58";
const CLAVE_TICKET = "formato-ticket";
const FORMAS_CAMBIABLES = ["efectivo", "tarjeta_debito", "tarjeta_credito", "transferencia"];

export default function DetalleVenta() {
  const { id } = useParams<{ id: string }>();

  const [v, setV] = useState<VentaDoc | null>(null);
  const [cargando, setCargando] = useState(true);
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [ticket, setTicket] = useState<"ticket80" | "ticket58">("ticket80");
  const [menu, setMenu] = useState(false);
  const [pestana, setPestana] = useState<"detalle" | "pagos" | "actividades">("detalle");
  // Estado de cierre y ediciones (0027); si falta la migración se asume abierta y sin edición
  const [cierre, setCierre] = useState<{ cerrada: boolean; ediciones: number; disponible: boolean; conAbono?: boolean }>({ cerrada: false, ediciones: 0, disponible: false });
  const [historial, setHistorial] = useState<{ fecha: string; accion: string; usuario: string; detalle: Record<string, unknown> }[] | null>(null);
  const [devoluciones, setDevoluciones] = useState<{ fecha: string; forma: string; importe: string; motivo: string | null }[]>([]);
  // Devolución de productos (0038)
  type DevProd = { id: string; fecha: string; destino: string; forma: string | null; importe: string; motivo: string; partidas: { producto: string; unidad: string; cantidad: number; importe: number }[] };
  const [devProd, setDevProd] = useState<DevProd[] | null>(null);
  // factor de la unidad vendida y, si el producto tiene CAJA y PIEZA, sus factores (para devolver cajas + piezas)
  type Renglon = { id: string; renglon: number; cantidad_entregada: number; cantidad_devuelta: number; factor: number; fCaja: number | null; fPieza: number | null };
  const [renglones, setRenglones] = useState<Renglon[]>([]);
  const [devolucion, setDevolucion] = useState<{ clave: string; cantidades: Record<string, string>; motivo: string; detalle: string; destino: "saldo_favor" | "dinero"; forma: string;
    cliente: { id: string; nombre: string } | null; almacen?: string } | null>(null);
  const [bodegas, setBodegas] = useState<{ id: string; nombre: string; sucursales: { codigo: string } | null }[]>([]);   // para elegir a dónde regresa (0068)
  const abiertaDevolucion = !!devolucion;
  useEffect(() => {
    if (!abiertaDevolucion || bodegas.length) return;
    supabase().from("almacenes").select("id, nombre, sucursales(codigo)").eq("activo", true).order("nombre")
      .then(({ data }: { data: unknown }) => setBodegas((data ?? []) as typeof bodegas));
  }, [abiertaDevolucion, bodegas.length]);
  // Reglas de devolución (0051): permiso para devolver en efectivo lo pagado con tarjeta
  const [reglasDev, setReglasDev] = useState<{ activas: boolean; puedeEfectivo: boolean }>({ activas: false, puedeEfectivo: false });
  const [buscaCli, setBuscaCli] = useState<{ texto: string; lista: { id: string; nombre: string; telefono: string | null }[]; nuevo: { nombre: string; telefono: string } | null }>({ texto: "", lista: [], nuevo: null });
  const [cancelacion, setCancelacion] = useState<{ motivo: string; detalle: string; devolver: "" | "si" | "no" } | null>(null);
  // Dinero de esta venta que ya está en cortes de caja cerrados (0089); null = consultando
  const [cortado, setCortado] = useState<{ forma: string; importe: string }[] | null>(null);
  const [pago, setPago] = useState<{ clave: string; forma: string; importe: string; referencia: string; comentarios: string } | null>(null);
  // Corregir la forma de un pago ya registrado (0074)
  const [cambioForma, setCambioForma] = useState<{ id: string; antes: string; forma: string; referencia: string; importe: string } | null>(null);
  // Cambiar el cliente y dejarla por cobrar (0088): p. ej. se capturó a Público en general como pagada por error
  type ClienteElegido = { id: string; nombre: string; limite: number; dias: number };
  const [cambioCli, setCambioCli] = useState<{ cliente: ClienteElegido | null; porCobrar: "" | "credito" | "pendiente" } | null>(null);

  // Cierra el menú de acciones al hacer clic fuera
  useEffect(() => {
    if (!menu) return;
    const h = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest("[aria-haspopup='menu'], [role='menu']")) setMenu(false); };
    window.addEventListener("click", h);
    return () => window.removeEventListener("click", h);
  }, [menu]);

  const recargar = useCallback(async () => {
    try {
      setV(await cargarVenta(id));
      const sb = supabase();
      const [ex, dv, dp, rg] = await Promise.all([
        sb.from("ventas").select("cerrada, ediciones, con_abono").eq("id", id).maybeSingle(),
        sb.from("venta_devoluciones").select("fecha, forma, importe, motivo").eq("venta_id", id).order("fecha"),
        sb.from("devoluciones_producto").select("id, fecha, destino, forma, importe, motivo, partidas").eq("venta_id", id).order("fecha"),
        sb.from("venta_partidas").select("id, renglon, cantidad_entregada, cantidad_devuelta, factor, productos(unidades_venta(nombre, factor))").eq("venta_id", id),
      ]);
      sb.from("devoluciones_producto").select("cliente_id").limit(1).then(async ({ error }: { error: unknown }) => {
        if (error) { setReglasDev({ activas: false, puedeEfectivo: true }); return; }
        const { data } = await sb.rpc("tiene_permiso", { p_permiso: "devolver_efectivo" });
        setReglasDev({ activas: true, puedeEfectivo: data === true });
      });
      setDevProd(dp.error ? null : (dp.data ?? []) as DevProd[]);
      type FilaRg = { id: string; renglon: number; cantidad_entregada: string; cantidad_devuelta: string; factor: string; productos: { unidades_venta: { nombre: string; factor: string }[] } | null };
      setRenglones(rg.error ? [] : ((rg.data ?? []) as unknown as FilaRg[]).map((x) => {
        const u = x.productos?.unidades_venta ?? [];
        const f = (re: RegExp) => { const y = u.find((z) => re.test(z.nombre.trim())); return y ? Number(y.factor) : null; };
        return { id: x.id, renglon: x.renglon, cantidad_entregada: Number(x.cantidad_entregada), cantidad_devuelta: Number(x.cantidad_devuelta),
          factor: Number(x.factor), fCaja: f(/^CAJAS?$/i), fPieza: f(/^(PIEZAS?|PZAS?|PZ)$/i) };
      }));
      const d = ex.data as { cerrada: boolean; ediciones: number; con_abono: boolean } | null;
      setCierre(ex.error || !d ? { cerrada: false, ediciones: 0, disponible: false } : { cerrada: d.cerrada, ediciones: d.ediciones, conAbono: d.con_abono, disponible: true });
      setDevoluciones(dv.error ? [] : (dv.data ?? []) as typeof devoluciones);
      setHistorial(null);
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setCargando(false); }
  }, [id]);

  const guardarDevolucion = async () => {
    if (!v || !devolucion) return;
    const motivo = [devolucion.motivo, devolucion.detalle.trim()].filter(Boolean).join(": ");
    if (!devolucion.motivo || (devolucion.motivo === "Otro" && !devolucion.detalle.trim())) { setMsg({ tipo: "error", texto: "Indica el motivo de la devolución." }); return; }
    setTrabajando(true);
    try {
      const partidas = renglones.map((rg) => ({ partida_id: rg.id, cantidad: cantDevuelta(rg, devolucion.cantidades) })).filter((x) => x.cantidad > 0);
      if (devolucion.destino === "saldo_favor" && v.cliente.es_publico_general && !devolucion.cliente) throw new Error("Elige o da de alta al cliente que recibe el saldo a favor.");
      const { data, error } = await supabase().rpc("devolver_productos", { p: { idempotency_key: devolucion.clave, venta_id: v.id, motivo,
        destino: devolucion.destino, forma: devolucion.destino === "dinero" ? devolucion.forma : null, partidas,
        cliente_id: devolucion.destino === "saldo_favor" && v.cliente.es_publico_general ? devolucion.cliente?.id ?? null : null,
        ...(devolucion.almacen ? { almacen_id: devolucion.almacen } : {}) } });
      if (error) {
        if (/devolver_productos/.test(error.message)) throw new Error("Falta ejecutar la migración 20261118000038_cartera_devoluciones.sql en Supabase.");
        throw error;
      }
      setDevolucion(null);
      setMsg({ tipo: "ok", texto: `Devolución registrada por ${mxn(data.importe)}${devolucion.destino === "saldo_favor" ? ` a favor de ${devolucion.cliente?.nombre ?? "el cliente"}` : ""}.` });
      await recargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  // Buscar o dar de alta al cliente que recibe el saldo a favor (ventas de Público en general)
  const buscarCliente = async (texto: string) => {
    setBuscaCli((b) => ({ ...b, texto }));
    const t = texto.trim().replace(/[%,()]/g, "");
    if (t.length < 2) { setBuscaCli((b) => ({ ...b, lista: [] })); return; }
    const { data } = await supabase().from("clientes").select("id, nombre, telefono").eq("activo", true).eq("es_publico_general", false)
      .or(`nombre.ilike.%${t}%,telefono.ilike.%${t}%,rfc.ilike.%${t}%`).order("nombre").limit(8);
    setBuscaCli((b) => ({ ...b, lista: (data ?? []) as { id: string; nombre: string; telefono: string | null }[] }));
  };
  const altaCliente = async () => {
    if ((!devolucion && !cambioCli) || !buscaCli.nuevo) return;
    const nombre = buscaCli.nuevo.nombre.trim();
    if (!nombre) { setMsg({ tipo: "error", texto: "Escribe el nombre del cliente." }); return; }
    const { data, error } = await supabase().from("clientes").insert({ nombre, telefono: buscaCli.nuevo.telefono.trim() || null }).select("id, nombre").single();
    if (error) { setMsg({ tipo: "error", texto: mensajeError(error) }); return; }
    if (cambioCli) await elegirCliente(data as { id: string; nombre: string });
    else if (devolucion) setDevolucion({ ...devolucion, cliente: data as { id: string; nombre: string } });
    setBuscaCli({ texto: "", lista: [], nuevo: null });
  };
  /** Cliente elegido en «Cambiar cliente»: con sus condiciones de crédito para sugerir cómo queda */
  const elegirCliente = async (c: { id: string; nombre: string }) => {
    const { data } = await supabase().from("clientes").select("limite_credito, dias_credito").eq("id", c.id).maybeSingle();
    const d = data as { limite_credito: string; dias_credito: number } | null;
    const cli = { id: c.id, nombre: c.nombre, limite: Number(d?.limite_credito ?? 0), dias: Number(d?.dias_credito ?? 0) };
    setCambioCli((x) => x && { cliente: cli, porCobrar: x.porCobrar === "credito" && cli.limite <= 0 ? "pendiente" : x.porCobrar });
    setBuscaCli({ texto: "", lista: [], nuevo: null });
  };
  const guardarCambioCliente = async () => {
    if (!v || !cambioCli) return;
    setTrabajando(true);
    try {
      const { data, error } = await supabase().rpc("cambiar_cliente_venta", { p: { venta_id: v.id, cliente_id: cambioCli.cliente?.id ?? null, por_cobrar: cambioCli.porCobrar || null } });
      if (error) throw /cambiar_cliente_venta/.test(error.message) ? new Error("Falta ejecutar la migración 20261219000088_cambiar_cliente_venta.sql en Supabase.") : error;
      const r = data as { pagos_quitados: string; saldo: string; vencimiento: string | null };
      setCambioCli(null);
      setMsg({ tipo: "ok", texto: cambioCli.porCobrar
        ? `Listo: la nota queda por cobrar ${mxn(r.saldo)}${r.vencimiento ? ` (vence el ${r.vencimiento.split("-").reverse().join("/")})` : ""}.${Number(r.pagos_quitados) > 0 ? ` Se quitaron ${mxn(r.pagos_quitados)} de pagos.` : ""}`
        : "Cliente cambiado." });
      await recargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const cargarHistorial = async () => {
    const { data, error } = await supabase().rpc("historial_venta", { p_venta: id });
    setHistorial(error ? [] : (data ?? []) as { fecha: string; accion: string; usuario: string; detalle: Record<string, unknown> }[]);
  };

  const cerrarVenta = async () => {
    if (!v || !(await confirmar(`¿Cerrar la venta ${folioDe(v)}?\nYa no se podrá editar (solo cancelar).`, { aceptar: "Cerrar venta" }))) return;
    setTrabajando(true);
    try {
      const { error } = await supabase().rpc("cerrar_venta", { p_venta: v.id });
      if (error) throw error;
      setMsg({ tipo: "ok", texto: `Venta ${folioDe(v)} cerrada.` });
      await recargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  useEffect(() => { recargar(); }, [recargar]);
  // Envíos agendados con esta nota (0059)
  const [envios, setEnvios] = useState<{ id: string; numero: number; fecha: string | null; hora: string | null; destino: string; estado: string }[]>([]);
  useEffect(() => {
    supabase().from("envio_ventas").select("envios(id, numero, fecha, hora, destino, estado)").eq("venta_id", id)
      .then(({ data, error }: { data: unknown; error: unknown }) => { if (!error) setEnvios(((data ?? []) as { envios: typeof envios[number] | null }[]).map((x) => x.envios).filter((x): x is typeof envios[number] => !!x && x.estado !== "cancelado")); });
  }, [id]);
  // Los avisos de éxito desaparecen solos
  useEffect(() => {
    if (msg?.tipo !== "ok") return;
    const t = setTimeout(() => setMsg(null), /Cambio|Ctrl\+V/.test(msg.texto) ? 10000 : 3500); // el cambio se deja más tiempo a la vista
    return () => clearTimeout(t);
  }, [msg]);
  useEffect(() => {
    try { const t = localStorage.getItem(CLAVE_TICKET); if (t === "ticket58" || t === "ticket80") setTicket(t); } catch { /* sin almacenamiento */ }
    const params = new URLSearchParams(window.location.search);
    const cambio = params.get("cambio");
    if (params.get("editada")) setMsg({ tipo: "ok", texto: "Cambios guardados." });
    if (params.get("nueva")) setMsg({ tipo: "ok", texto: `Venta guardada.${cambio && Number(cambio) > 0 ? ` Cambio: ${mxn(cambio)}.` : ""}` });
  }, []);

  const nombreArchivo = (f: Formato) => `${v ? archivoDe(v) : "Remision"}${f === "carta" ? "" : "_ticket"}.pdf`;

  const conPdf = async (f: Formato, fn: (b: Blob) => void | Promise<void>) => {
    if (!v) return;
    setTrabajando(true);
    try { await fn(await generarPdf(v, f)); } catch (e) { if ((e as Error).name !== "AbortError") setMsg({ tipo: "error", texto: mensajeError(e) }); }
    finally { setTrabajando(false); }
  };

  const imprimir = (f: Formato) => conPdf(f, (b) => {
    // Imprime el PDF tal cual en un marco oculto (mismo resultado que el archivo descargado)
    const url = URL.createObjectURL(b);
    const fr = document.createElement("iframe");
    fr.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    fr.src = url;
    fr.onload = () => { fr.contentWindow?.focus(); fr.contentWindow?.print(); setTimeout(() => { fr.remove(); URL.revokeObjectURL(url); }, 60_000); };
    document.body.appendChild(fr);
  });

  const descargar = (f: Formato) => conPdf(f, (b) => {
    const url = URL.createObjectURL(b);
    const a = Object.assign(document.createElement("a"), { href: url, download: nombreArchivo(f) });
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  const compartir = () => conPdf("carta", async (b) => {
    const archivo = new File([b], nombreArchivo("carta"), { type: "application/pdf" });
    if (navigator.canShare?.({ files: [archivo] })) await navigator.share({ files: [archivo], title: tituloDe(v!), text: resumenTexto(v!) });
    else setMsg({ tipo: "error", texto: "Este equipo no permite compartir archivos directamente. Usa “Descargar PDF” y adjúntalo." });
  });

  const correo = () => {
    if (!v) return;
    const asunto = encodeURIComponent(tituloDe(v));
    const cuerpo = encodeURIComponent(`${resumenTexto(v)}\n\n(Se adjunta el PDF.)`);
    window.location.href = `mailto:${v.cliente.correo_facturas ?? ""}?subject=${asunto}&body=${cuerpo}`;
    setMsg({ tipo: "ok", texto: "Se abrió tu programa de correo. Descarga el PDF y adjúntalo al mensaje." });
  };

  /**
   * WhatsApp con la nota:
   * - Celular: menú para compartir del equipo con el PDF adjunto (eliges WhatsApp y el contacto).
   * - Computadora: la nota se copia como imagen y se abre el chat del cliente; se pega con Ctrl+V.
   */
  const whatsapp = async () => {
    if (!v) return;
    const tel = (v.cliente.telefono ?? "").replace(/\D/g, "");
    const num = tel.length === 10 ? `52${tel}` : tel;
    const movil = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) && typeof navigator.canShare === "function";
    setTrabajando(true);
    try {
      const pdf = await generarPdf(v, "carta");
      if (movil) {
        const archivo = new File([pdf], nombreArchivo("carta"), { type: "application/pdf" });
        if (navigator.canShare({ files: [archivo] })) { await navigator.share({ files: [archivo], title: tituloDe(v) }); return; }
      }
      const copiada = await copiarImagen(await pdfAPng(pdf));
      const abierta = window.open(`https://wa.me/${num}`, "_blank");
      if (abierta) abierta.opener = null;
      setMsg(copiada
        ? { tipo: "ok", texto: `Nota copiada como imagen. En el chat de WhatsApp presiona Ctrl+V y envía.${abierta ? "" : " (Abre WhatsApp tú: el navegador bloqueó la ventana.)"}` }
        : { tipo: "error", texto: "Este navegador no permite copiar la imagen. Usa Acciones › Descargar imagen y adjúntala en WhatsApp." });
    } catch (e) {
      if ((e as Error).name !== "AbortError") setMsg({ tipo: "error", texto: mensajeError(e) });
    } finally { setTrabajando(false); }
  };

  /** Copia la nota como imagen o la descarga como PNG. */
  const imagen = async (modo: "copiar" | "descargar") => {
    if (!v) return;
    setTrabajando(true);
    try {
      const png = await pdfAPng(await generarPdf(v, "carta"));
      if (modo === "copiar") {
        setMsg(await copiarImagen(png)
          ? { tipo: "ok", texto: "Nota copiada como imagen. Pégala con Ctrl+V donde la necesites." }
          : { tipo: "error", texto: "Este navegador no permite copiar imágenes. Usa Descargar imagen." });
      } else {
        const url = URL.createObjectURL(png);
        Object.assign(document.createElement("a"), { href: url, download: `${archivoDe(v)}.png` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const MOTIVOS = ["Error en la captura", "El cliente ya no la quiere", "Devolución de material", "Se capturó dos veces", "Otro"];
  const abrirCancelacion = async () => {
    setCortado(null); setCancelacion({ motivo: "", detalle: "", devolver: "" });
    const { data, error } = await supabase().rpc("pagos_cortados", { p_venta: id });
    setCortado(error ? [] : (data ?? []) as { forma: string; importe: string }[]);   // sin la 0089 se cancela como antes
  };
  const confirmarCancelacion = async () => {
    if (!v || !cancelacion) return;
    const motivo = [cancelacion.motivo, cancelacion.detalle.trim()].filter(Boolean).join(": ");
    if (!cancelacion.motivo || (cancelacion.motivo === "Otro" && !cancelacion.detalle.trim())) { setMsg({ tipo: "error", texto: "Indica el motivo de la cancelación." }); return; }
    setTrabajando(true);
    try {
      const { error } = await supabase().rpc("cancelar_venta", { p_venta: v.id, p_motivo: motivo, ...(cortado?.length ? { p_devolver: cancelacion.devolver === "si" } : {}) });
      if (error) throw error;
      setCancelacion(null);
      setMsg({ tipo: "ok", texto: `Venta ${folioDe(v)} cancelada.` });
      await recargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const guardarPago = async () => {
    if (!v || !pago) return;
    setTrabajando(true);
    try {
      const { error } = await supabase().rpc("registrar_pago_venta", { p: {
        idempotency_key: pago.clave, venta_id: v.id, forma: pago.forma, importe: pago.importe,
        referencia: pago.referencia || null, comentarios: pago.comentarios || null,
      } });
      if (error) {
        if (/registrar_pago_venta/.test(error.message)) throw new Error("Falta ejecutar la migración 20261118000023_registrar_pago.sql en Supabase.");
        throw error;
      }
      setPago(null);
      setMsg({ tipo: "ok", texto: `Pago de ${mxn(pago.importe)} registrado.` });
      await recargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  const guardarCambioForma = async () => {
    if (!cambioForma) return;
    setTrabajando(true);
    try {
      const { error } = await supabase().rpc("corregir_forma_pago", { p: { pago_id: cambioForma.id, forma: cambioForma.forma, referencia: cambioForma.referencia || null } });
      if (error) {
        if (/corregir_forma_pago/.test(error.message)) throw new Error("Falta ejecutar la migración 20261208000074_corregir_forma_pago.sql en Supabase.");
        throw error;
      }
      setCambioForma(null);
      setMsg({ tipo: "ok", texto: `Forma de pago cambiada a ${FORMAS_PAGO[cambioForma.forma] ?? cambioForma.forma}.` });
      await recargar();
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); } finally { setTrabajando(false); }
  };

  // Atajos: Ctrl+P imprimir, F2 nueva venta
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") { e.preventDefault(); imprimir(ticket); }
      if (e.key === "F2") { e.preventDefault(); window.location.href = "/ventas/capturar"; }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  if (cargando) return <EsqueletoFicha />;
  if (!v) return (
    <div className="p-6">
      {msg?.tipo === "error"
        ? <div role="alert" className="mb-3 rounded px-4 py-2 bg-amber-100 text-amber-900">No se pudo abrir la venta: {msg.texto}</div>
        : <p className="mb-3">No se encontró la venta o no tienes acceso a su sucursal.</p>}
      <Link className="underline" href="/ventas/capturar">Nueva venta</Link>
    </div>
  );

  const cancelada = v.estado === "cancelada";
  const btn = "px-3 py-2 rounded border border-[var(--borde)] bg-[var(--panel)] hover:bg-[var(--resalte)] text-sm disabled:opacity-50";
  const formasPago = [...new Set(v.pagos.map((p) => FORMAS_PAGO[p.forma] ?? p.forma))].join(", ");
  const editable = !cancelada && !cierre.cerrada;
  // Primero lo que más se usa; después de cada `linea` empieza otro grupo
  const acciones: { texto: string; fn?: () => void; deshabilitado?: boolean; peligro?: boolean; nota?: string; linea?: boolean }[] = [
    ...(editable ? [{ texto: "Editar venta", fn: () => { window.location.href = `/ventas/capturar?editar=${v.id}`; }, deshabilitado: !cierre.disponible || !!v.factura_uuid,
      nota: cierre.disponible ? undefined : "Falta ejecutar la migración 20261118000027_ventas_editables.sql" }] : []),
    { texto: "Descargar PDF", fn: () => descargar("carta") },
    ...(!cancelada && Number(v.saldo) > 0 ? [{ texto: "Registrar pago",
      fn: () => setPago({ clave: crypto.randomUUID(), forma: "efectivo", importe: Number(v.saldo).toFixed(2), referencia: "", comentarios: "" }) }] : []),
    { texto: "Descargar imagen (PNG)", fn: () => imagen("descargar") },
    { texto: "Copiar imagen (PNG)", fn: () => imagen("copiar") },
    ...(editable ? [{ texto: "Cerrar venta", fn: cerrarVenta, deshabilitado: !cierre.disponible }] : []),

    { texto: "Enviar por WhatsApp", fn: whatsapp, linea: true },
    { texto: "Enviar por correo", fn: correo },
    { texto: "Compartir", fn: compartir },
    { texto: "Imprimir ticket", fn: () => imprimir(ticket) },
    { texto: "Imprimir carta", fn: () => imprimir("carta") },
    { texto: "Descargar PDF ticket", fn: () => descargar(ticket) },

    ...(editable ? [{ texto: "Cambiar cliente / dejar por cobrar", linea: true, fn: () => { setBuscaCli({ texto: "", lista: [], nuevo: null });
        setCambioCli({ cliente: null, porCobrar: Number(v.saldo) > 0 ? "" : v.cliente.es_publico_general ? "pendiente" : "" }); },
      deshabilitado: !!v.factura_uuid, nota: v.factura_uuid ? "La venta está facturada" : undefined }] : []),
    ...(!cancelada ? [{ texto: "Agendar envío", linea: !editable, fn: () => { window.location.href = `/agenda?nuevo=1&ventas=${v.id}`; } }] : []),
    ...(!cancelada && devProd !== null ? [{ texto: "Devolver productos", fn: () => setDevolucion({ clave: crypto.randomUUID(), cantidades: {}, motivo: "", detalle: "", cliente: null,
        destino: v.cliente.es_publico_general ? "dinero" as const : "saldo_favor" as const, forma: "efectivo" }),
      deshabilitado: !renglones.some((r) => r.cantidad_entregada - r.cantidad_devuelta > 0), nota: "Solo se devuelve material ya entregado" }] : []),
    { texto: "Emitir factura (CFDI)", deshabilitado: true, nota: "Disponible cuando se configure la facturación" },
    ...(!cancelada ? [{ texto: "Cancelar venta", fn: abrirCancelacion, deshabilitado: !!v.factura_uuid, peligro: true, linea: true }] : []),
  ];
  const Dato = ({ k, children }: { k: string; children: React.ReactNode }) => (
    <div className="py-0.5"><span className="font-medium">{k}:</span> <span className="text-[var(--tenue)]">{children}</span></div>
  );

  return (
    <div className="p-3 sm:p-5">
      {envios.map((e) => (
        <Link key={e.id} href="/agenda" className="block rounded px-4 py-2 bg-sky-50 text-sky-900 border border-sky-200 text-sm hover:underline">
          {e.estado === "por_programar" || !e.fecha
            ? <>🚚 Envío #{e.numero} <b>pendiente de programar</b> en la Agenda: falta ponerle día, destino e instrucciones.</>
            : <>🚚 Envío #{e.numero} {e.estado === "entregado" ? "entregado" : "agendado"} para el {new Date(`${e.fecha}T12:00:00`).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" })}
              {e.hora ? ` (${e.hora})` : ""} a {e.destino}{e.estado === "en_ruta" ? " · en ruta" : ""}</>}
        </Link>
      ))}
      {msg && (
        msg.tipo === "ok"
          // Aviso discreto: esquina inferior derecha y se quita solo
          ? <div role="status" className="fixed bottom-4 right-4 z-50 rounded-md px-4 py-2 text-sm shadow-lg bg-emerald-600 text-white">✓ {msg.texto}</div>
          : <div role="alert" className="mb-3 rounded px-4 py-2 bg-amber-100 text-amber-900">{msg.texto}</div>
      )}

      {/* Accesos rápidos */}
      <div className="flex flex-wrap gap-2 mb-3 items-center">
        <Link href="/ventas/capturar" className="btn-primario" title="F2">Nueva venta</Link>
        <button className={btn} disabled={trabajando} onClick={() => imprimir(ticket)} title="Ctrl+P">Imprimir ticket</button>
        <select aria-label="Ancho del ticket" className="campo !w-auto text-sm" value={ticket} onChange={(e) => {
          const t = e.target.value as "ticket80" | "ticket58"; setTicket(t); try { localStorage.setItem(CLAVE_TICKET, t); } catch { /* ignorar */ }
        }}>
          <option value="ticket80">80 mm</option><option value="ticket58">58 mm</option>
        </select>
        <span className="flex-1" />
        <Link href="/ventas/lista" className="underline text-sm">← Lista de ventas</Link>
      </div>

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] text-sm">
        {/* Barra de título con acciones */}
        <div className="flex items-center justify-between gap-3 px-4 py-2 text-white rounded-t-md" style={{ background: cancelada ? "var(--peligro)" : "var(--acento)" }}>
          <div className="text-lg font-semibold">{tituloDe(v).replace(/ (\S+)$/, " - $1")}</div>
          <div className="relative">
            <button className="px-3 py-1 rounded bg-white/15 hover:bg-white/25 text-sm" aria-haspopup="menu" aria-expanded={menu}
              onClick={() => setMenu(!menu)}>Acciones ▾</button>
            {menu && (
              <ul role="menu" className="absolute right-0 mt-1 w-72 max-w-[calc(100vw-2.5rem)] z-20 max-h-[calc(100vh-11rem)] overflow-y-auto bg-[var(--panel)] text-[var(--texto)] border border-[var(--borde)] rounded shadow-lg py-1">
                {acciones.map((a) => (
                  <li key={a.texto} className={a.linea ? "border-t border-[var(--borde)] mt-1 pt-1" : ""}>
                    <button role="menuitem" disabled={a.deshabilitado || trabajando} title={a.nota}
                      className={`w-full text-left px-3 py-1 hover:bg-[var(--resalte)] disabled:opacity-50 ${a.peligro ? "text-[var(--peligro)]" : ""}`}
                      onClick={() => { setMenu(false); a.fn?.(); }}>{a.texto}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Pestañas */}
        <div className="flex gap-1 border-b border-[var(--borde)] px-4 pt-2">
          {(["detalle", "pagos", "actividades"] as const).map((t) => (
            <button key={t} onClick={() => { setPestana(t); if (t === "actividades" && historial === null) cargarHistorial(); }}
              className={`px-3 py-1.5 rounded-t border border-b-0 ${pestana === t ? "border-[var(--borde)] bg-[var(--panel)] font-semibold" : "border-transparent text-[var(--acento)]"}`}>
              {t === "detalle" ? "Detalle" : t === "actividades" ? "Actividades" : <>Pagos <span className="ml-1 px-1.5 rounded-full text-xs text-white" style={{ background: "var(--acento)" }}>{v.pagos.length}</span></>}
            </button>
          ))}
        </div>

        <div className="p-4 sm:p-6">
          {pestana === "detalle" ? (
            <>
              <div className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <Dato k="Cliente">{v.cliente.razon_social || v.cliente.nombre}</Dato>
                  <Dato k="Teléfono">{v.cliente.telefono ?? ""}</Dato>
                  <Dato k="Capturó">{v.capturo ?? ""}</Dato>
                  <Dato k="Forma de pago">{formasPago || (v.tipo === "credito" ? "Crédito" : "")}</Dato>
                  <Dato k="Comentarios">{v.comentarios ?? ""}</Dato>
                </div>
                <div>
                  <Dato k="Tipo de venta">{tipoVentaDe(v.tipo, cierre.conAbono).largo}{v.tipo !== "credito" && cierre.conAbono ? " · PPD" : ""}</Dato>
                  <Dato k="Fecha">{fechaMx(v.fecha)}</Dato>
                  <Dato k="Sucursal">{v.sucursal.codigo} - {v.sucursal.nombre}</Dato>
                  <Dato k="Almacén">{v.almacen}</Dato>
                </div>
                <div>
                  <div className="py-0.5"><span className="font-medium">Estatus:</span>{" "}
                    <EstatusVenta estado={v.estado} saldo={v.saldo} cerrada={cierre.disponible ? cierre.cerrada : null} porEntregar={!cancelada && pendienteEntrega(v)} />
                    {cierre.ediciones > 0 && <span className="ml-1 px-1.5 rounded text-xs bg-sky-100 text-sky-900">Editada {cierre.ediciones}×</span>}
                    {v.factura_uuid && <span className="ml-1 px-1.5 rounded text-xs bg-sky-100 text-sky-900">Facturada</span>}
                  </div>
                  <Dato k="RFC">{v.cliente.rfc ?? ""}</Dato>
                  <Dato k="Vencimiento">{v.vencimiento?.split("-").reverse().join("/") ?? ""}</Dato>
                  <Dato k="Orden de compra">{v.orden_compra ?? ""}</Dato>
                  {cancelada && v.motivo_cancelacion && <Dato k="Motivo de cancelación">{v.motivo_cancelacion}</Dato>}
                </div>
              </div>

              {devProd && devProd.length > 0 && (
                <div className="mt-4 rounded border border-orange-200 bg-orange-50 px-3 py-2">
                  <div className="font-medium text-orange-900">Devoluciones de producto</div>
                  <ul className="mt-1 flex flex-col gap-1">
                    {devProd.map((d) => (
                      <li key={d.id}>
                        <span className="text-[var(--tenue)]">{fechaMx(d.fecha)}</span> · {d.partidas.map((x) => `${fmtCantidad(x.cantidad)} ${x.unidad} ${x.producto}`).join(", ")}
                        {" "}· <b>{mxn(d.importe)}</b> {d.destino === "saldo_nota" ? "descontados del saldo de la nota" : d.destino === "saldo_favor" ? "a favor del cliente" : `devueltos (${FORMAS_PAGO[d.forma ?? ""] ?? d.forma})`} · {d.motivo}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-5 text-[var(--tenue)]">Productos</div>
              <div className="overflow-x-auto mt-1">
                <table className="w-full min-w-[760px]">
                  <thead style={{ color: "var(--acento)" }}>
                    <tr className="text-left border-b border-[var(--borde)]">
                      <th className="py-1 pl-2 pr-3 font-normal">No</th><th className="pr-3 font-normal">Código</th><th className="pr-3 font-normal">Unidad</th>
                      <th className="pr-3 font-normal">Producto</th><th className="pr-3 font-normal text-right">Cant.</th><th className="pr-3 font-normal text-right">Entregado</th>
                      <th className="pr-3 font-normal text-right">Precio</th><th className="pr-3 font-normal text-right">Descuento</th><th className="pr-2 font-normal text-right">Importe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.partidas.map((p, i) => (
                      <tr key={p.renglon} className="border-b border-[var(--borde)] align-top" style={{ background: i % 2 ? "transparent" : "var(--cebra)" }}>
                        <td className="py-2 pl-2 pr-3">{p.renglon}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{p.sku}</td>
                        <td className="py-2 pr-3">{p.unidad}</td>
                        <td className="py-2 pr-3">{nombreConCaja(p.nombre, p.m2_por_caja, p.formato)}
                          {p.unidad !== p.unidad_base && <div className="text-xs text-[var(--tenue)]">= {fmtCantidad(p.cantidad_base)} {p.unidad_base}</div>}
                          {p.comentario && <div className="text-xs italic">{p.comentario}</div>}
                          {p.almacen && <div className={`text-xs ${p.almacen !== v.almacen ? "font-semibold" : ""}`} style={{ color: "var(--acento)" }}>Sale de: {p.almacen}</div>}
                          {p.vendida_sin_existencia && <div className="text-xs text-[var(--peligro)]">Vendida sin existencia suficiente</div>}
                        </td>
                        <td className="py-2 pr-3 text-right">{fmtCantidad(p.cantidad)}</td>
                        <td className={`py-2 pr-3 text-right ${Number(p.cantidad_entregada) < Number(p.cantidad) && !cancelada ? "text-amber-700 font-semibold" : ""}`}>{fmtCantidad(p.cantidad_entregada)}</td>
                        <td className="py-2 pr-3 text-right">{fmtPrecio(p.precio_unitario)}</td>
                        <td className="py-2 pr-3 text-right">{fmtImporte(p.descuento)}</td>
                        <td className="py-2 pr-2 text-right">{fmtImporte(p.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : pestana === "actividades" ? (
            <div className="max-w-3xl">
              {historial === null ? <div className="text-[var(--tenue)]">Cargando…</div>
                : !historial.length ? <div className="text-[var(--tenue)]">Sin actividades registradas (o falta la migración 0027).</div>
                : <ul className="flex flex-col gap-2">
                    {historial.map((h, i) => {
                      const d = h.detalle as { total?: string; exceso?: string; diferencia?: string; motivo?: string; forma?: string; importe?: string; antes?: { total?: string } };
                      const texto = h.accion === "editar" ? `Editó la venta: total ${mxn(d.antes?.total ?? 0)} → ${mxn(d.total ?? 0)}${Number(d.exceso) > 0 ? ` · diferencia de ${mxn(d.exceso!)} ${d.diferencia === "saldo_favor" ? "dejada a favor del cliente" : "devuelta"}` : ""}`
                        : h.accion === "cerrar" ? "Cerró la venta"
                        : h.accion === "devolucion" ? `Registró una devolución de ${mxn(d.importe ?? 0)} (${d.motivo ?? ""})`
                        : h.accion === "cancelar" ? `Canceló la venta${d.motivo ? `: ${d.motivo}` : ""}`
                        : h.accion === "forma_pago" ? `Cambió la forma de un pago de ${mxn(d.importe ?? 0)}: ${FORMAS_PAGO[(h.detalle.antes as { forma?: string } | null)?.forma ?? ""] ?? ""} → ${FORMAS_PAGO[d.forma ?? ""] ?? d.forma}`
                        : h.accion === "cliente" ? (() => {
                            const a = (h.detalle.antes ?? {}) as { cliente?: string }; const x = h.detalle as { cliente?: string; por_cobrar?: string; pagos_quitados?: string; saldo?: string };
                            return `Cambió el cliente: ${a.cliente ?? ""} → ${x.cliente ?? ""}${x.por_cobrar ? ` · quedó por cobrar ${mxn(x.saldo ?? 0)} ${x.por_cobrar === "credito" ? "a crédito" : "con saldo pendiente"}${Number(x.pagos_quitados) > 0 ? ` (se quitaron ${mxn(x.pagos_quitados!)} de pagos)` : ""}` : ""}`;
                          })()
                        : h.accion === "pago" ? `Registró un pago de ${mxn(d.importe ?? 0)} (${FORMAS_PAGO[d.forma ?? ""] ?? d.forma})`
                        : h.accion === "insert" || h.accion === "crear" ? "Creó la venta" : h.accion;
                      return <li key={i} className="border-b border-[var(--borde)] pb-2"><span className="text-[var(--tenue)]">{fechaMx(h.fecha)} · {h.usuario || "—"}</span><div>{texto}</div></li>;
                    })}
                  </ul>}
            </div>
          ) : (
            <table className="w-full max-w-2xl">
              <thead style={{ color: "var(--acento)" }}>
                <tr className="text-left border-b border-[var(--borde)]"><th className="py-1 font-normal">Fecha</th><th className="font-normal">Forma de pago</th><th className="font-normal">Referencia</th><th className="font-normal text-right">Importe</th><th /></tr>
              </thead>
              <tbody>
                {v.pagos.length ? v.pagos.map((p, i) => (
                  <tr key={i} className="border-b border-[var(--borde)]">
                    <td className="py-1.5 pr-3 whitespace-nowrap">{p.fecha ? fechaMx(p.fecha) : ""}</td><td className="pr-3">{FORMAS_PAGO[p.forma] ?? p.forma}</td><td className="pr-3">{p.referencia ?? ""}</td><td className="text-right">{fmtImporte(p.importe)}</td>
                    <td className="text-right pl-3">{p.id && !cancelada && !v.factura_uuid && FORMAS_CAMBIABLES.includes(p.forma) && (
                      <button className="underline text-xs" onClick={() => setCambioForma({ id: p.id!, antes: p.forma, forma: p.forma, referencia: p.referencia ?? "", importe: p.importe })}>Cambiar forma</button>)}</td>
                  </tr>
                )) : null}
                {devoluciones.map((d, i) => (
                  <tr key={`d${i}`} className="border-b border-[var(--borde)] text-[var(--peligro)]">
                    <td className="py-1.5 pr-3 whitespace-nowrap">{fechaMx(d.fecha)}</td><td className="pr-3">Devolución · {FORMAS_PAGO[d.forma] ?? d.forma}</td><td className="pr-3">{d.motivo || "Por edición de la venta"}</td><td className="text-right">−{fmtImporte(d.importe)}</td>
                  </tr>
                ))}
                {!v.pagos.length && !devoluciones.length ? <tr><td colSpan={4} className="py-3 text-[var(--tenue)]">Sin pagos registrados{v.tipo === "credito" ? " (venta a crédito)" : ""}.</td></tr> : null}
              </tbody>
            </table>
          )}

          {/* Totales */}
          <div className="flex justify-end mt-4">
            <dl className="grid grid-cols-[auto_auto] gap-x-10 gap-y-1 min-w-64">
              <dt>Subtotal:</dt><dd className="text-right">{fmtImporte(Number(v.subtotal) + Number(v.descuento))} MXN</dd>
              {Number(v.descuento) > 0 && <><dt>Descuento:</dt><dd className="text-right">−{fmtImporte(v.descuento)} MXN</dd></>}
              {Number(v.ieps) > 0 && <><dt>I.E.P.S.:</dt><dd className="text-right">{fmtImporte(v.ieps)} MXN</dd></>}
              <dt>I.V.A.:</dt><dd className="text-right">{fmtImporte(v.iva)} MXN</dd>
              <dt className="font-semibold">Total:</dt><dd className="text-right font-semibold">{fmtImporte(v.total)} MXN</dd>
              <dt className="mt-2">Pagado:</dt><dd className="text-right mt-2">{fmtImporte(v.pagado)} MXN</dd>
              {v.tipo === "credito" || Number(v.saldo) > 0
                ? <><dt>Saldo:</dt><dd className="text-right font-semibold">{fmtImporte(v.saldo)} MXN</dd></>
                : <><dt>Cambio:</dt><dd className="text-right">{fmtImporte(v.cambio)} MXN</dd></>}
            </dl>
          </div>
        </div>
      </section>
      {devolucion && (
        <Ventana titulo={`Devolver productos de ${folioDe(v)}`} onCerrar={() => setDevolucion(null)}>
          <p className="text-xs text-[var(--tenue)] mb-2">El material regresa al inventario de la bodega de donde salió. Solo se puede devolver lo ya entregado.</p>
          <table className="w-full text-sm">
            <thead style={{ color: "var(--acento)" }}><tr className="text-left border-b border-[var(--borde)]">
              <th className="font-normal py-1">Producto</th><th className="font-normal text-right pr-2">Puede devolver</th><th className="font-normal">Devuelve</th></tr></thead>
            <tbody>
              {v.partidas.map((p) => {
                const r = renglones.find((x) => x.renglon === p.renglon);
                const max = r ? r.cantidad_entregada - r.cantidad_devuelta : 0;
                if (!r || max <= 0) return null;
                const cp = conCajasPiezas(r);
                const set = (k: string, val: string) => setDevolucion({ ...devolucion, cantidades: { ...devolucion.cantidades, [k]: val.replace(/[^\d.]/g, "") } });
                const pedido = cantDevuelta(r, devolucion.cantidades);
                return (
                  <tr key={r.id} className="border-b border-[var(--borde)] align-top">
                    <td className="py-1.5 pr-2">{nombreConCaja(p.nombre, p.m2_por_caja, p.formato)}
                      {cp && pedido > 0 && <div className="text-xs text-[var(--tenue)]">= {fmtCantidad(pedido)} {p.unidad}</div>}
                      {pedido > max + 0.00001 && <div className="text-xs text-[var(--peligro)]">Es más de lo que puede devolver</div>}</td>
                    <td className="text-right pr-2 py-1.5 whitespace-nowrap">{cp ? textoCajasPiezas(r, max) : `${fmtCantidad(max)} ${p.unidad}`}</td>
                    <td className="py-1">{cp ? (
                      <div className="flex gap-1">
                        <label className="text-xs w-20">Cajas<input className="campo !py-1 text-right" inputMode="numeric" placeholder="0" value={devolucion.cantidades[`${r.id}:c`] ?? ""} onChange={(e) => set(`${r.id}:c`, e.target.value.replace(/\D/g, ""))} /></label>
                        <label className="text-xs w-20">Piezas<input className="campo !py-1 text-right" inputMode="numeric" placeholder="0" value={devolucion.cantidades[`${r.id}:p`] ?? ""} onChange={(e) => set(`${r.id}:p`, e.target.value.replace(/\D/g, ""))} /></label>
                      </div>
                    ) : (
                      <input className="campo !py-1 text-right w-28" inputMode="decimal" placeholder="0" value={devolucion.cantidades[r.id] ?? ""} onChange={(e) => set(r.id, e.target.value)} />
                    )}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {(() => {
            const total = v.partidas.reduce((s, p) => {
              const r = renglones.find((x) => x.renglon === p.renglon);
              const c = r ? cantDevuelta(r, devolucion.cantidades) : 0;
              return s + (c > 0 ? Math.round(Number(p.total) * c / Number(p.cantidad) * 100) / 100 : 0);
            }, 0);
            const debe = Number(v.saldo) || 0;
            const desc = Math.min(debe, total);
            return <div className="text-right mt-2">Importe a devolver: <b>{mxn(total)}</b>
              <div className="text-xs text-[var(--tenue)]">Al precio que pagó en esta nota (con sus descuentos), no al precio de lista.</div>
              {debe > 0 && total > 0 && <div className="mt-1 rounded px-2 py-1 bg-sky-50 text-sky-900 text-left text-xs">
                La nota todavía debe {mxn(debe)}: primero se descuentan <b>{mxn(desc)}</b> de ese saldo.
                {total > debe ? <> Lo que sobra, <b>{mxn(total - debe)}</b>, se devuelve o queda a favor como elijas abajo.</> : " No se le devuelve dinero."}</div>}</div>;
          })()}
          <label className="block mt-3">¿A qué bodega regresa el material?
            <select className="campo" value={devolucion.almacen ?? ""}
              onChange={(e) => setDevolucion({ ...devolucion, almacen: e.target.value })}>
              <option value="">A la bodega de donde salió cada producto</option>
              {bodegas.map((b) => <option key={b.id} value={b.id}>{b.sucursales?.codigo ? `${b.sucursales.codigo} · ` : ""}{b.nombre}</option>)}
            </select>
            {devolucion.almacen && <span className="text-xs text-amber-800">Todo lo devuelto entra a esta bodega, aunque haya salido de otra.</span>}
          </label>
          <label className="block mt-3">Motivo
            <select className="campo" value={devolucion.motivo} onChange={(e) => setDevolucion({ ...devolucion, motivo: e.target.value })}>
              <option value="">— Elige —</option>
              {["Le sobró material", "Material dañado o defectuoso", "Se equivocó de modelo o tono", "Otro"].map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
          <label className="block mt-2">Detalle {devolucion.motivo === "Otro" ? "*" : "(opcional)"}
            <input className="campo" value={devolucion.detalle} onChange={(e) => setDevolucion({ ...devolucion, detalle: e.target.value })} />
          </label>
          <div className="mt-3 flex flex-col gap-1">
            <label className="flex items-center gap-2">
              <input type="radio" checked={devolucion.destino === "saldo_favor"} onChange={() => setDevolucion({ ...devolucion, destino: "saldo_favor" })} />
              Dejarlo como saldo a favor {v.cliente.es_publico_general ? "de un cliente" : "del cliente"}
            </label>
            {devolucion.destino === "saldo_favor" && v.cliente.es_publico_general && (
              <div className="ml-6 rounded border border-[var(--borde)] p-2 flex flex-col gap-2">
                {devolucion.cliente ? (
                  <div className="flex items-center justify-between gap-2">
                    <span>Saldo a favor de: <b>{devolucion.cliente.nombre}</b></span>
                    <button className="underline text-xs" onClick={() => setDevolucion({ ...devolucion, cliente: null })}>Cambiar</button>
                  </div>
                ) : buscaCli.nuevo ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-xs">Nombre *<input className="campo !py-1" autoFocus value={buscaCli.nuevo.nombre} onChange={(e) => setBuscaCli({ ...buscaCli, nuevo: { ...buscaCli.nuevo!, nombre: e.target.value } })} /></label>
                    <label className="text-xs">Teléfono<input className="campo !py-1" inputMode="tel" value={buscaCli.nuevo.telefono} onChange={(e) => setBuscaCli({ ...buscaCli, nuevo: { ...buscaCli.nuevo!, telefono: e.target.value } })} /></label>
                    <div className="sm:col-span-2 flex justify-end gap-3 text-sm">
                      <button className="underline" onClick={() => setBuscaCli({ ...buscaCli, nuevo: null })}>Cancelar</button>
                      <button className="btn-primario !py-1" onClick={altaCliente}>Dar de alta</button>
                    </div>
                  </div>
                ) : (<>
                  <p className="text-xs text-[var(--tenue)]">La venta fue a Público en general: elige al cliente que se queda con el saldo, o dalo de alta.</p>
                  <div className="flex gap-2">
                    <input className="campo !py-1" placeholder="Buscar por nombre o teléfono…" value={buscaCli.texto} onChange={(e) => buscarCliente(e.target.value)} />
                    <button className="btn-primario !py-1 whitespace-nowrap" onClick={() => setBuscaCli({ ...buscaCli, nuevo: { nombre: buscaCli.texto, telefono: "" } })}>+ Nuevo</button>
                  </div>
                  {buscaCli.lista.length > 0 && (
                    <ul className="border border-[var(--borde)] rounded max-h-40 overflow-auto">
                      {buscaCli.lista.map((c) => (
                        <li key={c.id}><button className="w-full text-left px-2 py-1 hover:bg-[var(--resalte)]" onClick={() => { setDevolucion({ ...devolucion, cliente: { id: c.id, nombre: c.nombre } }); setBuscaCli({ texto: "", lista: [], nuevo: null }); }}>
                          {c.nombre}{c.telefono && <span className="text-xs text-[var(--tenue)]"> · {c.telefono}</span>}</button></li>
                      ))}
                    </ul>
                  )}
                </>)}
              </div>
            )}
            <label className="flex items-center gap-2">
              <input type="radio" checked={devolucion.destino === "dinero"} onChange={() => setDevolucion({ ...devolucion, destino: "dinero" })} /> Devolverle el dinero
              {devolucion.destino === "dinero" && (
                <select className="campo !py-1 !w-auto" value={devolucion.forma} onChange={(e) => setDevolucion({ ...devolucion, forma: e.target.value })}>
                  <option value="efectivo">en efectivo</option><option value="transferencia">por transferencia</option>
                  <option value="tarjeta_debito">a tarjeta de débito</option><option value="tarjeta_credito">a tarjeta de crédito</option>
                </select>
              )}
            </label>
          </div>
          {(() => {
            // Venta pagada con tarjeta: en efectivo o transferencia solo hasta lo que pagó así (0051)
            if (!reglasDev.activas || devolucion.destino !== "dinero" || !["efectivo", "transferencia"].includes(devolucion.forma)) return null;
            const tarjeta = v.pagos.filter((x) => x.forma.startsWith("tarjeta")).reduce((a, x) => a + Number(x.importe), 0);
            if (tarjeta <= 0) return null;
            const otro = v.pagos.filter((x) => x.forma === "efectivo" || x.forma === "transferencia").reduce((a, x) => a + Number(x.importe), 0)
              - devoluciones.filter((x) => x.forma === "efectivo" || x.forma === "transferencia").reduce((a, x) => a + Number(x.importe), 0);
            const total = renglones.reduce((a, rg) => {
              const pa = v.partidas.find((x) => x.renglon === rg.renglon); const c = cantDevuelta(rg, devolucion.cantidades);
              return a + (pa && c > 0 ? Math.round(Number(pa.total) * c / Number(pa.cantidad) * 100) / 100 : 0);
            }, 0);
            const resto = Math.max(total - (Number(v.saldo) || 0), 0);   // lo que no se descuenta del saldo de la nota
            if (resto <= Math.max(otro, 0) + 0.005) return null;
            return (
              <div role="alert" className="mt-3 rounded px-3 py-2 text-sm bg-amber-100 text-amber-900">
                Esta venta se pagó con tarjeta{otro > 0 ? ` (en efectivo o transferencia solo pagó ${mxn(otro)})` : ""}: no se devuelve en {devolucion.forma === "efectivo" ? "efectivo" : "transferencia"}.
                {reglasDev.puedeEfectivo
                  ? <b> Tienes permiso para autorizarla; quedará registrado que la autorizaste tú.</b>
                  : <> Déjalo como <b>saldo a favor</b> o <b>contacta a matriz</b> (llamada o WhatsApp) para que un gerente o administrador la autorice y la registre.</>}
              </div>
            );
          })()}
          <p className="text-xs text-amber-800 mt-3">Al registrar la devolución la venta queda cerrada y ya no se podrá cancelar.</p>
          <div className="flex justify-end gap-3 mt-4">
            <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={() => setDevolucion(null)}>Cerrar</button>
            <button className="btn-primario" disabled={trabajando || !devolucion.motivo || !renglones.some((rg) => cantDevuelta(rg, devolucion.cantidades) > 0)
              || (devolucion.destino === "saldo_favor" && v.cliente.es_publico_general && !devolucion.cliente && !(Number(v.saldo) > 0))}
              onClick={guardarDevolucion}>{trabajando ? "Guardando…" : "Registrar devolución"}</button>
          </div>
        </Ventana>
      )}

      {cambioCli && (() => {
        const quitables = v.pagos.filter((x) => FORMAS_CAMBIABLES.includes(x.forma)).reduce((a, x) => a + Number(x.importe), 0);
        const otros = Number(v.pagado) - quitables;   // saldo a favor o anticipo: se quedan
        const cli = cambioCli.cliente;
        const sinCliente = !cli && v.cliente.es_publico_general;
        const radio = (val: "" | "credito" | "pendiente", texto: React.ReactNode, deshab = false) => (
          <label className={`flex items-start gap-2 ${deshab ? "opacity-50" : ""}`}>
            <input type="radio" className="mt-1" disabled={deshab} checked={cambioCli.porCobrar === val} onChange={() => setCambioCli({ ...cambioCli, porCobrar: val })} /><span>{texto}</span>
          </label>);
        return (
          <Ventana titulo={`Cambiar cliente de ${folioDe(v)}`} onCerrar={() => setCambioCli(null)}>
            <p className="text-sm">Cliente actual: <b>{v.cliente.razon_social || v.cliente.nombre}</b></p>
            <div className="mt-2 rounded border border-[var(--borde)] p-2 flex flex-col gap-2">
              {cli ? (
                <div className="flex items-center justify-between gap-2">
                  <span>Nuevo cliente: <b>{cli.nombre}</b>
                    <span className="block text-xs text-[var(--tenue)]">{cli.limite > 0 ? `Crédito: ${cli.dias} días, límite ${mxn(cli.limite)}` : "Sin crédito autorizado"}</span></span>
                  <button className="underline text-xs" onClick={() => setCambioCli({ ...cambioCli, cliente: null })}>Cambiar</button>
                </div>
              ) : buscaCli.nuevo ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="text-xs">Nombre *<input className="campo !py-1" autoFocus value={buscaCli.nuevo.nombre} onChange={(e) => setBuscaCli({ ...buscaCli, nuevo: { ...buscaCli.nuevo!, nombre: e.target.value } })} /></label>
                  <label className="text-xs">Teléfono<input className="campo !py-1" inputMode="tel" value={buscaCli.nuevo.telefono} onChange={(e) => setBuscaCli({ ...buscaCli, nuevo: { ...buscaCli.nuevo!, telefono: e.target.value } })} /></label>
                  <div className="sm:col-span-2 flex justify-end gap-3 text-sm">
                    <button className="underline" onClick={() => setBuscaCli({ ...buscaCli, nuevo: null })}>Cancelar</button>
                    <button className="btn-primario !py-1" onClick={altaCliente}>Dar de alta</button>
                  </div>
                </div>
              ) : (<>
                <p className="text-xs text-[var(--tenue)]">{v.cliente.es_publico_general ? "Elige al cliente de esta nota o dalo de alta." : "Elige otro cliente si se capturó al que no era (o déjalo así para solo dejarla por cobrar)."}</p>
                <div className="flex gap-2">
                  <input className="campo !py-1" autoFocus placeholder="Buscar por nombre o teléfono…" value={buscaCli.texto} onChange={(e) => buscarCliente(e.target.value)} />
                  <button className="btn-primario !py-1 whitespace-nowrap" onClick={() => setBuscaCli({ ...buscaCli, nuevo: { nombre: buscaCli.texto, telefono: "" } })}>+ Nuevo</button>
                </div>
                {buscaCli.lista.length > 0 && (
                  <ul className="border border-[var(--borde)] rounded max-h-40 overflow-auto">
                    {buscaCli.lista.map((c) => (
                      <li key={c.id}><button className="w-full text-left px-2 py-1 hover:bg-[var(--resalte)]" onClick={() => elegirCliente(c)}>
                        {c.nombre}{c.telefono && <span className="text-xs text-[var(--tenue)]"> · {c.telefono}</span>}</button></li>
                    ))}
                  </ul>
                )}
              </>)}
            </div>
            {quitables > 0 && (
              <div className="mt-3 flex flex-col gap-1.5">
                <div className="text-[var(--tenue)]">¿Cómo queda el pago?</div>
                {radio("", <>Sigue pagada ({mxn(v.pagado)}); solo cambia el cliente</>)}
                {radio("pendiente", <><b>Por cobrar</b> (vence a los {cli?.dias || PLAZO_POR_COBRAR} días de la fecha de la venta)</>)}
                {cambioCli.porCobrar && <p className="mt-1 rounded px-3 py-2 text-xs bg-amber-50 text-amber-900">
                  Se quitan los pagos registrados ({mxn(quitables)} en efectivo, tarjeta o transferencia) y la nota queda debiendo {mxn(Number(v.total) - Math.max(otros, 0))}.
                  El corte de caja en curso se ajusta solo. Si el cliente sí dejó algo, regístralo después con «Registrar pago».
                  No se puede si algún pago ya entró en un corte de caja cerrado.</p>}
              </div>
            )}
            {sinCliente && cambioCli.porCobrar && <p className="text-xs text-[var(--peligro)] mt-2">Para dejarla por cobrar elige o da de alta al cliente.</p>}
            <div className="flex justify-end gap-3 mt-4">
              <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={() => setCambioCli(null)}>Cancelar</button>
              <button className="btn-primario" disabled={trabajando || (!cli && !cambioCli.porCobrar) || sinCliente || (!!cli && cli.id === v.cliente.id && !cambioCli.porCobrar)}
                onClick={guardarCambioCliente}>{trabajando ? "Guardando…" : "Guardar"}</button>
            </div>
          </Ventana>
        );
      })()}

      {cambioForma && (
        <Ventana titulo="Cambiar forma de pago" onCerrar={() => setCambioForma(null)}>
          <p className="text-sm text-[var(--tenue)]">Para corregir un error de captura. El importe ({mxn(cambioForma.importe)}) no cambia y el corte de caja se ajusta solo.
            No se puede si el pago ya entró en un corte cerrado o si la venta tiene devoluciones de dinero.</p>
          <div className="grid gap-3 sm:grid-cols-2 mt-3">
            <label>Antes<input className="campo" readOnly value={FORMAS_PAGO[cambioForma.antes] ?? cambioForma.antes} /></label>
            <label>Ahora
              <select className="campo" autoFocus value={cambioForma.forma} onChange={(e) => setCambioForma({ ...cambioForma, forma: e.target.value })}>
                {FORMAS_CAMBIABLES.map((f) => <option key={f} value={f}>{FORMAS_PAGO[f]}</option>)}
              </select>
            </label>
            <label className="sm:col-span-2">Referencia
              <input className="campo" placeholder="Folio de transferencia, últimos 4 dígitos…" value={cambioForma.referencia} onChange={(e) => setCambioForma({ ...cambioForma, referencia: e.target.value })} />
            </label>
          </div>
          <div className="flex justify-end gap-3 mt-4">
            <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={() => setCambioForma(null)}>Cancelar</button>
            <button className="btn-primario" disabled={trabajando || cambioForma.forma === cambioForma.antes} onClick={guardarCambioForma}>{trabajando ? "Guardando…" : "Guardar"}</button>
          </div>
        </Ventana>
      )}

      {pago && (
        <Ventana titulo="Registrar pago" onCerrar={() => setPago(null)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Forma de pago
              <select className="campo" value={pago.forma} onChange={(e) => setPago({ ...pago, forma: e.target.value })}>
                <option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option>
                <option value="tarjeta_debito">Tarjeta de débito</option><option value="tarjeta_credito">Tarjeta de crédito</option>
              </select>
            </label>
            <label>Referencia
              <input className="campo" placeholder="Folio de transferencia, últimos 4 dígitos…" value={pago.referencia} onChange={(e) => setPago({ ...pago, referencia: e.target.value })} />
            </label>
            <label>Importe (MXN)
              <input className="campo" inputMode="decimal" value={pago.importe} onChange={(e) => setPago({ ...pago, importe: e.target.value })} />
              <span className="text-xs text-[var(--tenue)]">Saldo pendiente: {mxn(v.saldo)}</span>
            </label>
            <label>Fecha
              <input className="campo" readOnly value={new Date().toLocaleDateString("es-MX", { timeZone: "America/Mexico_City" })} />
            </label>
            <label className="sm:col-span-2">Comentarios
              <textarea className="campo h-16" value={pago.comentarios} onChange={(e) => setPago({ ...pago, comentarios: e.target.value })} />
            </label>
          </div>
          <div className="flex justify-end gap-3 mt-4">
            <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={() => setPago(null)}>Cancelar</button>
            <button className="btn-primario" disabled={trabajando || !(Number(pago.importe) > 0)} onClick={guardarPago}>{trabajando ? "Guardando…" : "Guardar"}</button>
          </div>
        </Ventana>
      )}

      {cancelacion && (
        <Ventana titulo={`Cancelar venta ${folioDe(v)}`} onCerrar={() => setCancelacion(null)}>
          <p className="rounded px-3 py-2 bg-amber-50 text-amber-900">
            El material regresa al inventario del almacén y la venta queda cancelada con sus pagos. Esta acción no se puede deshacer.
          </p>
          <label className="block mt-3">Motivo
            <select className="campo" value={cancelacion.motivo} onChange={(e) => setCancelacion({ ...cancelacion, motivo: e.target.value })}>
              <option value="">— Elige —</option>{MOTIVOS.map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
          <label className="block mt-3">Detalle {cancelacion.motivo === "Otro" ? "*" : "(opcional)"}
            <textarea className="campo h-16" value={cancelacion.detalle} onChange={(e) => setCancelacion({ ...cancelacion, detalle: e.target.value })} />
          </label>
          {!!cortado?.length && (
            <fieldset className="mt-3 rounded border border-[var(--borde)] px-3 py-2">
              <legend className="px-1 font-semibold">¿Se le regresó el dinero al cliente? *</legend>
              <p className="text-sm text-[var(--tenue)]">Su pago ({cortado.map((x) => `${FORMAS_PAGO[x.forma] ?? x.forma} $${fmtImporte(x.importe)}`).join(" + ")}) ya está en un corte de caja cerrado. Ese corte no se modifica.</p>
              <label className="flex gap-2 items-start mt-2"><input type="radio" name="devolver" className="mt-1" checked={cancelacion.devolver === "si"} onChange={() => setCancelacion({ ...cancelacion, devolver: "si" })} />
                <span>Sí: sale de la caja y se resta en el corte de esta semana.</span></label>
              <label className="flex gap-2 items-start mt-1"><input type="radio" name="devolver" className="mt-1" checked={cancelacion.devolver === "no"} onChange={() => setCancelacion({ ...cancelacion, devolver: "no" })} />
                <span>No salió dinero (por ejemplo, la nota se capturó dos veces): la caja no cambia.</span></label>
            </fieldset>
          )}
          <div className="flex justify-end gap-3 mt-4">
            <button className="px-4 py-2 rounded border border-[var(--borde)]" onClick={() => setCancelacion(null)}>Cerrar</button>
            <button className="px-4 py-2 rounded text-white disabled:opacity-50" style={{ background: "var(--peligro)" }}
              disabled={trabajando || !cancelacion.motivo || !cortado || (cortado.length > 0 && !cancelacion.devolver)} onClick={confirmarCancelacion}>{trabajando ? "Cancelando…" : "Cancelar venta"}</button>
          </div>
        </Ventana>
      )}
    </div>
  );
}

/** Ventana modal sencilla (fondo oscuro, se cierra con la X o el fondo). */
function Ventana({ titulo, onCerrar, children }: { titulo: string; onCerrar: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onClick={onCerrar}>
      <div role="dialog" aria-label={titulo} className="bg-[var(--panel)] rounded-md shadow-lg w-full max-w-xl p-5 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-3">
          <h2 className="text-lg font-semibold">{titulo}</h2>
          <button aria-label="Cerrar" className="text-[var(--peligro)] text-lg" onClick={onCerrar}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** ¿Se devuelve en cajas + piezas? (el producto tiene unidad CAJA y PIEZA) */
type RenglonDev = { id: string; factor: number; fCaja: number | null; fPieza: number | null };
function conCajasPiezas(r: RenglonDev): boolean { return !!(r.fCaja && r.fPieza && r.fCaja > r.fPieza); }
/** Cantidad a devolver en la unidad en que se vendió el renglón (6 decimales) */
function cantDevuelta(r: RenglonDev, c: Record<string, string>): number {
  if (conCajasPiezas(r)) {
    const base = Number(c[`${r.id}:c`] || 0) * r.fCaja! + Number(c[`${r.id}:p`] || 0) * r.fPieza!;
    return Math.round(base / r.factor * 1e6) / 1e6;
  }
  return Number(c[r.id] || 0) || 0;
}
/** "3 cajas 2 pz" a partir de una cantidad en la unidad del renglón */
function textoCajasPiezas(r: RenglonDev, cant: number): string {
  const piezas = Math.round(cant * r.factor / r.fPieza!);
  const porCaja = Math.round(r.fCaja! / r.fPieza!);
  const cj = Math.floor(piezas / porCaja), pz = piezas - cj * porCaja;
  return [cj ? `${cj} caja${cj === 1 ? "" : "s"}` : "", pz ? `${pz} pz` : ""].filter(Boolean).join(" ") || "0";
}
