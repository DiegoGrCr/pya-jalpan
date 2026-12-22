"use client";
/** Configuración > Usuarios: alta de usuarios (p. ej. uno por sucursal), rol, sucursales, contraseña y estado. */
import { confirmar, pedirTexto } from "@/lib/dialogos";
import { useCallback, useEffect, useState } from "react";
import { TEMAS, aplicarTema } from "@/lib/temas";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { ROLES, Rol, USUARIO_VALIDO } from "@/lib/usuarios";

interface Sucursal { id: string; codigo: string; nombre: string; activa: boolean }
interface Usuario { user_id: string; nombre: string; rol: Rol; activo: boolean; usuario: string | null; propietario?: boolean; usuario_sucursales: { sucursal_id: string }[] }

const vacio = { usuario: "", nombre: "", contrasena: "", rol: "cajero" as Rol, sucursales: [] as string[], predeterminada: "" };

async function llamar(cuerpo: Record<string, unknown>) {
  const r = await fetch("/api/usuarios", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error ?? "No se pudo guardar.");
  return d;
}

export default function Usuarios() {
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [propietario, setPropietario] = useState(false);
  const [yo, setYo] = useState<string | null>(null);
  const [yoCorreo, setYoCorreo] = useState<string | null>(null);
  const [form, setForm] = useState(vacio);
  const [editando, setEditando] = useState<string | null>(null);
  const [edicion, setEdicion] = useState<{ nombre: string; rol: Rol; sucursales: string[]; predeterminada: string }>({ nombre: "", rol: "cajero", sucursales: [], predeterminada: "" });
  const [msg, setMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [temas, setTemas] = useState<Record<string, string | null> | null>(null);   // null = falta la migración 0036
  const [enLinea, setEnLinea] = useState<Record<string, { equipo: string | null; ultima: string }> | null>(null); // null = falta la 0049
  /** Sucursal predeterminada de cada usuario (user_id → sucursal_id); null = falta la migración 0083 */
  const [predet, setPredet] = useState<Record<string, string> | null>(null);

  const cargar = useCallback(async () => {
    try {
      const sb = supabase();
      sb.from("perfiles").select("user_id, tema").then(({ data, error }: { data: unknown; error: unknown }) =>
        setTemas(error ? null : Object.fromEntries(((data ?? []) as { user_id: string; tema: string | null }[]).map((x) => [x.user_id, x.tema]))));
      sb.from("sesiones_activas").select("user_id, equipo, ultima_actividad").not("sesion_id", "is", null)
        .then(({ data, error }: { data: unknown; error: unknown }) => {
          if (error) { setEnLinea(null); return; }
          const vivo = Date.now() - 3 * 60_000;
          setEnLinea(Object.fromEntries(((data ?? []) as { user_id: string; equipo: string | null; ultima_actividad: string }[])
            .filter((x) => new Date(x.ultima_actividad).getTime() > vivo)
            .map((x) => [x.user_id, { equipo: x.equipo, ultima: x.ultima_actividad }])));
        });
      sb.from("usuario_sucursales").select("user_id, sucursal_id").eq("predeterminada", true)
        .then(({ data, error }: { data: unknown; error: unknown }) =>
          setPredet(error ? null : Object.fromEntries(((data ?? []) as { user_id: string; sucursal_id: string }[]).map((x) => [x.user_id, x.sucursal_id]))));
      const [u, s, a, sesion, prop] = await Promise.all([
        sb.from("perfiles").select("user_id, nombre, rol, activo, usuario, propietario, usuario_sucursales(sucursal_id)").order("nombre"),
        sb.from("sucursales").select("id, codigo, nombre, activa").order("codigo"),
        sb.rpc("es_admin"),
        sb.auth.getUser(),
        sb.rpc("es_propietario"),
      ]);
      if (u.error) {
        if (/usuario/.test(u.error.message) && /exist|could not find/i.test(u.error.message))
          throw new Error("Falta ejecutar la migración 20261113000013_usuarios.sql en Supabase.");
        throw u.error;
      }
      setUsuarios((u.data ?? []) as Usuario[]);
      setSucursales((s.data ?? []) as Sucursal[]);
      setAdmin(a.data === true);
      setPropietario(prop.data === true);
      setYo(sesion.data.user?.id ?? null);
      setYoCorreo(sesion.data.user?.email ?? null);
    } catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const ejecutar = async (fn: () => Promise<unknown>, ok: string) => {
    setTrabajando(true); setMsg(null);
    try { await fn(); setMsg({ tipo: "ok", texto: ok }); await cargar(); return true; }
    catch (e) { setMsg({ tipo: "error", texto: mensajeError(e) }); return false; }
    finally { setTrabajando(false); }
  };

  const crear = async (e: React.FormEvent) => {
    e.preventDefault();
    const usuario = form.usuario.trim().toLowerCase();
    const { predeterminada, ...datos } = form;
    const pred = predet !== null && form.sucursales.includes(predeterminada) ? { sucursal_predeterminada: predeterminada } : {};
    if (await ejecutar(() => llamar({ accion: "crear", ...datos, usuario, ...pred }), `Usuario "${usuario}" creado. Ya puede iniciar sesión con su usuario y contraseña.`))
      setForm(vacio);
  };

  const cambiarContrasena = async (u: Usuario) => {
    const c = await pedirTexto(`Nueva contraseña para ${u.nombre}`, { etiqueta: "Contraseña (mínimo 8 caracteres)", campo: "contrasena", minimo: 8, aceptar: "Guardar" });
    if (!c) return;
    if (c.length < 8) { setMsg({ tipo: "error", texto: "La contraseña debe tener al menos 8 caracteres." }); return; }
    ejecutar(() => llamar({ accion: "actualizar", user_id: u.user_id, contrasena: c }), `Contraseña de ${u.nombre} actualizada.`);
  };

  const alternarActivo = (u: Usuario) =>
    ejecutar(() => llamar({ accion: "actualizar", user_id: u.user_id, activo: !u.activo }),
      u.activo ? `${u.nombre} desactivado: ya no puede iniciar sesión.` : `${u.nombre} activado.`);

  const cerrarSesion = async (u: Usuario) => {
    if (!(await confirmar(`¿Cerrar la sesión de ${u.nombre}?\nSi está trabajando, lo que no haya guardado se perderá.`, { aceptar: "Cerrar sesión", peligro: true }))) return;
    ejecutar(async () => {
      const { error } = await supabase().rpc("cerrar_sesion_usuario", { p: { user_id: u.user_id } });
      if (error) throw error;
    }, `Sesión de ${u.nombre} cerrada. Ya puede entrar desde otro equipo.`);
  };

  const guardarEdicion = async (u: Usuario) => {
    const { predeterminada, ...datos } = edicion;
    const pred = predet !== null ? { sucursal_predeterminada: datos.sucursales.includes(predeterminada) ? predeterminada : null } : {};
    if (await ejecutar(() => llamar({ accion: "actualizar", user_id: u.user_id, ...datos, ...pred }), `Cambios de ${edicion.nombre} guardados.`))
      setEditando(null);
  };

  const nombreSuc = (id: string) => { const s = sucursales.find((x) => x.id === id); return s ? `${s.codigo} - ${s.nombre}` : "?"; };
  /** Sucursales del usuario en el orden de la lista (por código) */
  const ordenSuc = (ids: string[]) => sucursales.map((s) => s.id).filter((id) => ids.includes(id));
  /** Casillas de sucursales y, si tiene más de una, cuál le sale de inicio al capturar */
  const casillas = (sel: string[], pred: string, cambiar: (v: string[], pred: string) => void) => (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {sucursales.filter((s) => s.activa || sel.includes(s.id)).map((s) => (
          <label key={s.id} className="text-sm whitespace-nowrap">
            <input type="checkbox" checked={sel.includes(s.id)}
              onChange={(e) => {
                const v = e.target.checked ? [...sel, s.id] : sel.filter((x) => x !== s.id);
                cambiar(v, v.includes(pred) ? pred : "");
              }} /> {s.codigo} - {s.nombre}
          </label>
        ))}
      </div>
      {predet !== null && sel.length > 1 && (
        <label className="text-sm max-w-md">Sucursal predeterminada (la que le sale al capturar ventas, cotizaciones y apartados)
          <select className="campo" value={sel.includes(pred) ? pred : ""} onChange={(e) => cambiar(sel, e.target.value)}>
            <option value="">Sin elegir: la primera por código</option>
            {sucursales.filter((s) => sel.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.codigo} - {s.nombre}</option>)}
          </select>
        </label>
      )}
    </div>
  );

  if (admin === false) return <div className="p-5">Solo un administrador puede administrar usuarios.</div>;

  const usuarioInvalido = form.usuario !== "" && !USUARIO_VALIDO.test(form.usuario.trim().toLowerCase());

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4">
      <h1 className="text-xl font-semibold">Usuarios</h1>
      {msg && (
        <div role="alert" className={`rounded px-4 py-2 ${msg.tipo === "ok" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{msg.texto}</div>
      )}

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] p-4">
        <div className="barra-seccion">Nuevo usuario</div>
        <form onSubmit={crear} className="grid gap-3 mt-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
          <label>Usuario (para iniciar sesión)
            <input className={`campo ${usuarioInvalido ? "campo-requerido" : ""}`} required autoComplete="off" placeholder="p. ej. sucursal2"
              value={form.usuario} onChange={(e) => setForm({ ...form, usuario: e.target.value.replace(/\s/g, "").toLowerCase() })} />
            {usuarioInvalido && <span className="text-xs text-[var(--peligro)]">3 a 30: minúsculas, números, punto o guion</span>}
          </label>
          <label>Nombre
            <input className="campo" required placeholder="p. ej. Mostrador sucursal 2" value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
          </label>
          <label>Contraseña (mínimo 8)
            <input className="campo" required type="password" autoComplete="new-password" minLength={8}
              value={form.contrasena} onChange={(e) => setForm({ ...form, contrasena: e.target.value })} />
          </label>
          <label>Rol
            <select className="campo" value={form.rol} onChange={(e) => setForm({ ...form, rol: e.target.value as Rol })}>
              {Object.entries(ROLES).filter(([k]) => propietario || k !== "administrador").map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
          </label>
          <div className="sm:col-span-2 lg:col-span-4">
            <div className="mb-1">Sucursales donde puede trabajar{form.rol === "administrador" ? " (el administrador ve todas)" : form.rol === "facturacion" ? " (no hace falta: Contabilidad ve todas y no puede vender ni modificar)" : ""}</div>
            {casillas(form.sucursales, form.predeterminada, (v, pred) => setForm({ ...form, sucursales: v, predeterminada: pred }))}
          </div>
          <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
            <button className="btn-primario" disabled={trabajando || usuarioInvalido}>{trabajando ? "Guardando…" : "Crear usuario"}</button>
          </div>
        </form>
      </section>

      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] p-4 overflow-x-auto">
        <table className="w-full text-sm min-w-[760px]">
          <thead style={{ color: "var(--acento)" }}>
            <tr className="text-left"><th className="py-1 font-normal">Usuario</th><th className="font-normal">Nombre</th><th className="font-normal">Rol</th>
              <th className="font-normal">Sucursales</th><th className="font-normal">Estado</th><th className="font-normal">Color</th><th></th></tr>
          </thead>
          <tbody>
            {usuarios.map((u) => {
              const sus = u.usuario_sucursales.map((x) => x.sucursal_id);
              const esYo = u.user_id === yo;
              // Administradores y propietario solo los administra el propietario
              const editable = propietario || (u.rol !== "administrador" && !u.propietario);
              if (editando === u.user_id) return (
                <tr key={u.user_id} className="border-t border-[var(--borde)] align-top">
                  <td className="py-2">{u.usuario ?? (u.user_id === yo && yoCorreo ? yoCorreo : <span className="text-[var(--tenue)]">(correo)</span>)}</td>
                  <td className="py-1"><input className="campo" value={edicion.nombre} onChange={(e) => setEdicion({ ...edicion, nombre: e.target.value })} /></td>
                  <td className="py-1">
                    <select className="campo" value={edicion.rol} disabled={esYo} onChange={(e) => setEdicion({ ...edicion, rol: e.target.value as Rol })}>
                      {Object.entries(ROLES).filter(([k]) => propietario || k !== "administrador").map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                    </select>
                  </td>
                  <td className="py-2">{casillas(edicion.sucursales, edicion.predeterminada, (v, pred) => setEdicion({ ...edicion, sucursales: v, predeterminada: pred }))}</td>
                  <td className="py-2">{u.activo ? "Activo" : "Inactivo"}</td>
                  <td />
                  <td className="py-2 text-right whitespace-nowrap">
                    <button className="underline mr-3" onClick={() => setEditando(null)}>Cancelar</button>
                    <button className="btn-primario" disabled={trabajando} onClick={() => guardarEdicion(u)}>Guardar</button>
                  </td>
                </tr>
              );
              return (
                <tr key={u.user_id} className="border-t border-[var(--borde)] align-top" style={u.activo ? undefined : { opacity: 0.55 }}>
                  <td className="py-2">{u.usuario ?? (u.user_id === yo && yoCorreo ? yoCorreo : <span className="text-[var(--tenue)]">(correo)</span>)}</td>
                  <td className="py-2">{u.nombre}{u.propietario && <span className="text-xs text-[var(--tenue)]"> (propietario)</span>}{esYo && <span className="text-xs text-[var(--tenue)]"> (tú)</span>}</td>
                  <td className="py-2">{ROLES[u.rol] ?? u.rol}</td>
                  <td className="py-2">{u.rol === "administrador" && !sus.length ? "Todas" : !sus.length ? "—" : ordenSuc(sus).map((id, i) => (
                    <span key={id}>{i > 0 && ", "}{nombreSuc(id)}
                      {sus.length > 1 && predet?.[u.user_id] === id && <span className="ml-1 px-1.5 rounded text-xs bg-emerald-100 text-emerald-900" title="Es la que le sale al capturar">predeterminada</span>}
                    </span>
                  ))}</td>
                  <td className="py-2">{u.activo ? "Activo" : "Inactivo"}
                    {enLinea?.[u.user_id] && <div className="text-xs text-emerald-700" title={`Última actividad: ${new Date(enLinea[u.user_id].ultima).toLocaleTimeString("es-MX")}`}>
                      ● En línea{enLinea[u.user_id].equipo ? ` · ${enLinea[u.user_id].equipo}` : ""}</div>}
                  </td>
                  <td className="py-1">
                    {temas && admin ? (
                      <select className="campo !py-1 !w-auto text-xs" value={temas[u.user_id] ?? ""} aria-label={`Color de interfaz de ${u.nombre}`}
                        onChange={async (e) => {
                          const tema = e.target.value;
                          const { error } = await supabase().rpc("cambiar_tema_usuario", { p: { user_id: u.user_id, tema } });
                          if (error) { setMsg({ tipo: "error", texto: mensajeError(error) }); return; }
                          setTemas({ ...temas, [u.user_id]: tema || null });
                          if (esYo) aplicarTema(tema);
                          setMsg({ tipo: "ok", texto: `Color de ${u.nombre}: ${TEMAS[tema || "verde"].nombre}. Se ve al volver a entrar.` });
                        }}>
                        <option value="">{TEMAS.verde.nombre}</option>
                        {Object.entries(TEMAS).filter(([k]) => k !== "verde").map(([k, t]) => <option key={k} value={k}>{t.nombre}</option>)}
                      </select>
                    ) : <span className="text-xs text-[var(--tenue)]">{temas ? TEMAS[temas[u.user_id] ?? "verde"]?.nombre : "—"}</span>}
                  </td>
                  <td className="py-2 text-right whitespace-nowrap">
                    {editable && <>
                    <button className="underline mr-3" onClick={() => { setEditando(u.user_id); setEdicion({ nombre: u.nombre, rol: u.rol, sucursales: sus, predeterminada: predet?.[u.user_id] ?? "" }); }}>Editar</button>
                    <button className="underline mr-3" disabled={trabajando} onClick={() => cambiarContrasena(u)}>Contraseña</button>
                    {!esYo && !u.propietario && <button className="underline" disabled={trabajando} onClick={() => alternarActivo(u)}>{u.activo ? "Desactivar" : "Activar"}</button>}
                    {!esYo && enLinea?.[u.user_id] && <button className="underline ml-3" disabled={trabajando} onClick={() => cerrarSesion(u)}>Cerrar sesión</button>}
                    </>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
