"use client";
/**
 * Menús de la barra superior:
 *  · ＋ «Nuevo…»: atajos para crear lo más común desde cualquier pantalla (según el rol).
 *  · Círculo con iniciales o foto «Mi cuenta»: quién eres, cambiar tu contraseña, tu foto, tu color y cerrar sesión.
 * Se cierran al tocar fuera o con Esc.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { fotoPerfil } from "@/lib/imagenes";
import { supabase } from "@/lib/supabase/client";
import { TEMAS, aplicarTema } from "@/lib/temas";
import { ROLES, type Rol } from "@/lib/usuarios";

function useCerrarFuera(abierto: boolean, cerrar: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: MouseEvent | TouchEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) cerrar(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") cerrar(); };
    document.addEventListener("mousedown", fuera);
    document.addEventListener("touchstart", fuera);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", fuera); document.removeEventListener("touchstart", fuera); document.removeEventListener("keydown", esc); };
  }, [abierto, cerrar]);
  return ref;
}

const caja = "absolute right-0 top-10 z-40 min-w-56 rounded-md border border-[var(--borde)] bg-white text-gray-800 shadow-lg py-1 text-sm";
const opcion = "block w-full text-left px-3 py-2 hover:bg-[var(--resalte)]";

export function MenuNuevo({ rol }: { rol: Rol | null }) {
  const [abierto, setAbierto] = useState(false);
  const [recibe, setRecibe] = useState(false);
  const ref = useCerrarFuera(abierto, () => setAbierto(false));
  useEffect(() => {
    supabase().rpc("tiene_permiso", { p_permiso: "recibir_mercancia" })
      .then(({ data, error }: { data: unknown; error: unknown }) => setRecibe(!error && data === true));
  }, []);
  const vende = rol !== "almacenista";
  const opciones = [
    vende && { href: "/ventas/capturar", texto: "Venta" },
    vende && { href: "/ventas/capturar?cotizar=1", texto: "Cotización" },
    vende && { href: "/ventas/capturar?apartar=1", texto: "Apartado" },
    vende && { href: "/ventas/clientes?nuevo=1", texto: "Cliente" },
    vende && { href: "/finanzas/corte?gasto=1", texto: "Gasto" },
    { href: "/agenda?nuevo=1", texto: "Envío en la Agenda" },
    recibe && { href: "/inventarios/recepcion/nueva", texto: "Recepción de mercancía" },
  ].filter(Boolean) as { href: string; texto: string }[];
  return (
    <div className="relative" ref={ref}>
      <button className="text-xl w-8 h-8 grid place-items-center rounded hover:bg-white/10" title="Nuevo…" aria-haspopup="menu" aria-expanded={abierto}
        onClick={() => setAbierto((v) => !v)}>＋</button>
      {abierto && (
        <div className={caja} role="menu">
          <div className="px-3 py-1 text-xs text-gray-500">Nuevo…</div>
          {opciones.map((o) => (
            <Link key={o.href} href={o.href} className={opcion} role="menuitem" onClick={() => setAbierto(false)}>{o.texto}</Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function MenuCuenta({ nombre, rol, onSalir }: { nombre: string; rol: Rol | null; onSalir: () => void }) {
  const [abierto, setAbierto] = useState(false);
  const [datos, setDatos] = useState<{ id: string; acceso: string; sucursales: string; tema: string } | null>(null);
  const [cambio, setCambio] = useState<{ actual: string; nueva: string; repetir: string } | null>(null);
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const ref = useCerrarFuera(abierto, () => { setAbierto(false); setCambio(null); setMsg(null); });
  // Foto de perfil (0076): se carga al entrar para mostrarla en el círculo
  const [foto, setFoto] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return;
      const { data, error } = await sb.from("perfiles").select("foto").eq("user_id", user.id).maybeSingle();
      if (!error) setFoto((data as { foto?: string | null } | null)?.foto ?? null);
    })();
  }, []);
  const cambiarFoto = async (nueva: string | null) => {
    if (!datos) return;
    setMsg(null);
    const { error } = await supabase().rpc("cambiar_foto_usuario", { p: { user_id: datos.id, foto: nueva } });
    if (error) setMsg({ tipo: "error", texto: /cambiar_foto_usuario/.test(error.message) ? "Falta ejecutar la migración 20261208000076_logo_sucursal_foto_usuario.sql en Supabase." : error.message });
    else { setFoto(nueva); setMsg({ tipo: "ok", texto: nueva ? "Foto guardada." : "Foto quitada." }); }
  };

  useEffect(() => {
    if (!abierto || datos) return;
    (async () => {
      const sb = supabase();
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return;
      const [p, s] = await Promise.all([
        sb.from("perfiles").select("usuario, tema").eq("user_id", user.id).maybeSingle(),
        sb.from("usuario_sucursales").select("sucursales(codigo, nombre)").eq("user_id", user.id),
      ]);
      const perfil = (p.data ?? {}) as { usuario?: string | null; tema?: string | null };
      const sucs = ((s.data ?? []) as unknown as { sucursales: { codigo: string; nombre: string } | null }[])
        .map((x) => x.sucursales).filter(Boolean).map((x) => `${x!.codigo} - ${x!.nombre}`).sort();
      setDatos({ id: user.id, acceso: perfil.usuario || user.email || "", sucursales: sucs.join(", "), tema: perfil.tema || "verde" });
    })();
  }, [abierto, datos]);

  const iniciales = nombre.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();

  const guardarContrasena = async () => {
    if (!cambio) return;
    if (!cambio.actual) { setMsg({ tipo: "error", texto: "Escribe tu contraseña actual." }); return; }
    if (cambio.nueva.length < 8) { setMsg({ tipo: "error", texto: "La contraseña debe tener al menos 8 caracteres." }); return; }
    if (cambio.nueva !== cambio.repetir) { setMsg({ tipo: "error", texto: "Las dos contraseñas no coinciden." }); return; }
    if (cambio.nueva === cambio.actual) { setMsg({ tipo: "error", texto: "La nueva contraseña debe ser distinta a la actual." }); return; }
    setTrabajando(true); setMsg(null);
    const sb = supabase();
    // Confirmar que quien está frente a la pantalla conoce la contraseña actual
    const { data: { user } } = await sb.auth.getUser();
    const comprobacion = user?.email ? await sb.auth.signInWithPassword({ email: user.email, password: cambio.actual }) : { error: new Error("sin correo") };
    if (comprobacion.error) {
      setTrabajando(false);
      setMsg({ tipo: "error", texto: "La contraseña actual no es correcta." });
      return;
    }
    const { error } = await sb.auth.updateUser({ password: cambio.nueva });
    setTrabajando(false);
    if (error) setMsg({ tipo: "error", texto: /different|same/i.test(error.message) ? "La nueva contraseña debe ser distinta a la actual." : error.message });
    else { setCambio(null); setMsg({ tipo: "ok", texto: "Contraseña cambiada." }); }
  };

  const cambiarTema = async (tema: string) => {
    if (!datos) return;
    const anterior = datos.tema;
    setDatos({ ...datos, tema }); aplicarTema(tema); setMsg(null);
    const { error } = await supabase().rpc("cambiar_tema_usuario", { p: { user_id: datos.id, tema } });
    if (error) {
      setDatos({ ...datos, tema: anterior }); aplicarTema(anterior);
      setMsg({ tipo: "error", texto: /propio color|administrador/.test(error.message) ? "Falta ejecutar la migración 20261207000070_tema_propio.sql en Supabase." : error.message });
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setAbierto((v) => !v)} title="Mi cuenta" aria-haspopup="menu" aria-expanded={abierto}
        className="w-8 h-8 rounded-full grid place-items-center text-sm font-semibold overflow-hidden" style={{ background: "var(--acento)" }}>
        {foto ? <img src={foto} alt="" className="w-full h-full object-cover" /> : iniciales || "?"}
      </button>
      {abierto && (
        <div className={`${caja} w-72`} role="menu">
          <div className="px-3 py-2 border-b border-[var(--borde)]">
            <div className="font-semibold">{nombre}</div>
            {datos?.acceso && <div className="text-xs text-gray-500 break-all">{datos.acceso}</div>}
            {rol && <div className="text-xs mt-1">{ROLES[rol]}</div>}
            {datos && <div className="text-xs text-gray-500 mt-0.5">{datos.sucursales || "Sin sucursal asignada"}</div>}
          </div>

          {cambio ? (
            <div className="px-3 py-2 flex flex-col gap-2">
              <label className="text-xs">Contraseña actual
                <input className="campo w-full" type="password" autoComplete="current-password" autoFocus value={cambio.actual}
                  onChange={(e) => setCambio({ ...cambio, actual: e.target.value })} /></label>
              <label className="text-xs">Nueva contraseña (mínimo 8)
                <input className="campo w-full" type="password" autoComplete="new-password" value={cambio.nueva}
                  onChange={(e) => setCambio({ ...cambio, nueva: e.target.value })} /></label>
              <label className="text-xs">Repítela
                <input className="campo w-full" type="password" autoComplete="new-password" value={cambio.repetir}
                  onChange={(e) => setCambio({ ...cambio, repetir: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") guardarContrasena(); }} /></label>
              <div className="flex gap-2 justify-end">
                <button className="px-2 py-1" onClick={() => { setCambio(null); setMsg(null); }}>Cancelar</button>
                <button className="btn-primario" disabled={trabajando} onClick={guardarContrasena}>{trabajando ? "Guardando…" : "Guardar"}</button>
              </div>
            </div>
          ) : (
            <button className={opcion} onClick={() => { setCambio({ actual: "", nueva: "", repetir: "" }); setMsg(null); }}>Cambiar mi contraseña</button>
          )}

          <div className="px-3 py-2 flex items-center gap-2 text-xs">
            <span className="shrink-0">Mi foto</span>
            {foto && <img src={foto} alt="" className="w-8 h-8 rounded-full object-cover" />}
            <label className={`underline ${datos ? "cursor-pointer" : "opacity-50"}`}>{foto ? "Cambiar" : "Subir foto"}
              <input type="file" accept="image/*" className="hidden" disabled={!datos} onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                try { await cambiarFoto(await fotoPerfil(f)); } catch (er) { setMsg({ tipo: "error", texto: er instanceof Error ? er.message : String(er) }); }
              }} />
            </label>
            {foto && <button className="underline text-red-700" onClick={() => cambiarFoto(null)}>Quitar</button>}
          </div>

          <div className="px-3 py-2 flex items-center gap-2">
            <span className="text-xs shrink-0">Mi color</span>
            <select className="campo flex-1" value={datos?.tema ?? "verde"} disabled={!datos} onChange={(e) => cambiarTema(e.target.value)}>
              {Object.entries(TEMAS).map(([k, t]) => <option key={k} value={k}>{t.nombre}</option>)}
            </select>
          </div>

          {msg && <div className={`mx-3 mb-2 rounded px-2 py-1 text-xs ${msg.tipo === "ok" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{msg.texto}</div>}

          <div className="border-t border-[var(--borde)] mt-1 pt-1">
            <button className={`${opcion} text-red-700`} onClick={onSalir}>Cerrar sesión</button>
          </div>
        </div>
      )}
    </div>
  );
}
