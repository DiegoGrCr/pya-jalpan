"use client";
/**
 * Estructura común: barra superior + menú lateral por módulos + ruta (breadcrumb).
 * Los módulos siguen el mismo orden que usa el personal hoy:
 * Inicio · Compras · Inventarios · Ventas · Finanzas · Créditos · Reportes · Configuración.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { aplicarTema } from "@/lib/temas";
import { supabase } from "@/lib/supabase/client";
import { NOMBRE_SISTEMA } from "@/lib/marca";
import IconoDeMenu, { type IconoMenu } from "@/components/IconosMenu";
import { MenuCuenta, MenuNuevo } from "@/components/MenusEncabezado";
import CamposDecimales from "@/components/CamposDecimales";
import type { Rol } from "@/lib/usuarios";
import { LATIDO_MS, dejarSesion, latirSesion, salirLocal } from "@/lib/sesion";

interface Item { texto: string; href: string }
interface Grupo { texto: string; icono: IconoMenu; href?: string; items?: Item[] }

export const MENU: Grupo[] = [
  { texto: "Inicio", icono: "inicio", href: "/" },
  { texto: "Agenda", icono: "agenda", href: "/agenda" },
  { texto: "Chat", icono: "chat", href: "/chat" },
  { texto: "Compras", icono: "compras", items: [
    { texto: "Productos", href: "/compras/productos" },
    { texto: "Proveedores", href: "/compras/proveedores" },
    { texto: "Catálogos", href: "/compras/catalogos" },
  ] },
  { texto: "Inventarios", icono: "inventarios", items: [
    { texto: "Almacenes y existencias", href: "/inventarios/existencias" },
    { texto: "Hoja de bodega", href: "/inventarios/hoja" },
    { texto: "Recepción de mercancía", href: "/inventarios/recepcion" },
    { texto: "Traspasos", href: "/inventarios/traspasos" },
    { texto: "Ajustes y conteo", href: "/inventarios/ajustes" },
  ] },
  { texto: "Ventas", icono: "ventas", items: [
    { texto: "Clientes", href: "/ventas/clientes" },
    { texto: "Cotizaciones", href: "/ventas/cotizaciones" },
    { texto: "Apartados", href: "/ventas/apartados" },
    { texto: "Lista de ventas", href: "/ventas/lista" },
    { texto: "Devoluciones", href: "/ventas/devoluciones" },
    { texto: "Capturar venta", href: "/ventas/capturar" },
    { texto: "Punto de venta", href: "/pos" },
  ] },
  { texto: "Finanzas", icono: "finanzas", items: [
    { texto: "Cuentas por cobrar", href: "/finanzas/cuentas-por-cobrar" },
    { texto: "Pagos de clientes", href: "/finanzas/pagos" },
    { texto: "Corte de caja", href: "/finanzas/corte" },
    { texto: "Gastos", href: "/finanzas/gastos" },
  ] },
  { texto: "Créditos", icono: "creditos", items: [
    { texto: "Estado de cuenta de clientes", href: "/creditos/estado-de-cuenta" },
    { texto: "Facturar ventas", href: "/creditos/facturar" },
    { texto: "Notas de crédito", href: "/creditos/notas-de-credito" },
  ] },
  { texto: "Reportes", icono: "reportes", items: [
    { texto: "Ventas", href: "/reportes/ventas" },
    { texto: "Resumen contable", href: "/reportes/contable" },
    { texto: "Inventarios", href: "/reportes/inventarios" },
    { texto: "Cobranza", href: "/reportes/cobranza" },
  ] },
  { texto: "Configuración", icono: "configuracion", items: [
    { texto: "Empresa y documentos", href: "/configuracion/empresa" },
    { texto: "Sucursales", href: "/configuracion/sucursales" },
    { texto: "Usuarios", href: "/configuracion/usuarios" },
  ] },
];

/** Pantallas solo para operar (vender); no se muestran a Contabilidad / Facturación */
const SOLO_OPERACION = ["/ventas/capturar", "/pos"];

/** Texto de la ruta para el breadcrumb: "Ventas › Capturar venta" */
export function rutaDe(path: string): string[] {
  for (const g of MENU) {
    if (g.href === path) return [g.texto];
    const it = g.items?.find((i) => path === i.href || path.startsWith(i.href + "/"));
    if (it) return [g.texto, it.texto];
  }
  return [];
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [usuario, setUsuario] = useState<string>("");
  // Contabilidad / Facturación: solo consulta (0053), sin opciones para vender
  const [soloConsulta, setSoloConsulta] = useState(false);
  const [rol, setRol] = useState<Rol | null>(null);
  const [abierto, setAbierto] = useState<string | null>(() => rutaDe(path)[0] ?? null);
  const [menuMovil, setMenuMovil] = useState(false);

  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return;
      const { data } = await sb.from("perfiles").select("nombre, rol").eq("user_id", user.id).maybeSingle();
      setUsuario(data?.nombre ?? user.email ?? "");
      setSoloConsulta(data?.rol === "facturacion");
      setRol((data?.rol ?? null) as Rol | null);
      // Color de interfaz del usuario (0036); si falta la migración se queda el normal
      const tema = await sb.from("perfiles").select("tema").eq("user_id", user.id).maybeSingle();
      if (!tema.error) aplicarTema((tema.data as { tema: string | null } | null)?.tema);
    })();
  }, []);

  useEffect(() => { setMenuMovil(false); }, [path]);

  // Avisos del menú: pendientes de la Agenda (envíos por programar, atrasados y los de hoy).
  // Se revisan al cambiar de pantalla y cada 2 minutos; si falta la migración de la agenda, no se muestra nada.
  const [avisos, setAvisos] = useState<{ porProgramar: number; atrasados: number; hoy: number }>({ porProgramar: 0, atrasados: 0, hoy: 0 });
  useEffect(() => {
    let vivo = true;
    const revisar = async () => {
      const sb = supabase();
      const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
      const contar = async (q: PromiseLike<{ count: number | null; error: unknown }>) => { const r = await q; return r.error ? 0 : r.count ?? 0; };
      const [pp, at, hy] = await Promise.all([
        contar(sb.from("envios").select("id", { count: "exact", head: true }).eq("estado", "por_programar")),
        contar(sb.from("envios").select("id", { count: "exact", head: true }).in("estado", ["programado", "en_ruta"]).lt("fecha", hoy)),
        contar(sb.from("envios").select("id", { count: "exact", head: true }).in("estado", ["programado", "en_ruta"]).eq("fecha", hoy)),
      ]);
      if (vivo) setAvisos({ porProgramar: pp, atrasados: at, hoy: hy });
    };
    revisar();
    const h = setInterval(revisar, 120_000);
    window.addEventListener("agenda:cambio", revisar);   // la Agenda avisa al guardar o cambiar un envío
    return () => { vivo = false; clearInterval(h); window.removeEventListener("agenda:cambio", revisar); };
  }, [path]);
  const pendientesAgenda = avisos.porProgramar + avisos.atrasados;

  // Chat (0069): mensajes sin leer; al instante con cada mensaje nuevo
  const [noLeidosChat, setNoLeidosChat] = useState(0);
  useEffect(() => {
    let vivo = true;
    const sb = supabase();
    const revisar = async () => {
      const { data, error } = await sb.rpc("chat_no_leidos");
      if (!error && vivo) setNoLeidosChat(((data ?? []) as { no_leidos: number }[]).reduce((a, x) => a + Number(x.no_leidos), 0));
    };
    revisar();
    const ch = sb.channel("aviso-chat").on("postgres_changes", { event: "INSERT", schema: "public", table: "mensajes" }, () => revisar()).subscribe();
    window.addEventListener("chat:cambio", revisar);
    const h = setInterval(revisar, 120_000);
    return () => { vivo = false; sb.removeChannel(ch); window.removeEventListener("chat:cambio", revisar); clearInterval(h); };
  }, []);
  const textoAvisoAgenda = [avisos.porProgramar && `${avisos.porProgramar} por programar`, avisos.atrasados && `${avisos.atrasados} atrasado${avisos.atrasados === 1 ? "" : "s"}`,
    avisos.hoy && `${avisos.hoy} para hoy`].filter(Boolean).join(" · ");

  // Un usuario, una sesión (0049): cada minuto avisa que este navegador sigue abierto.
  // Si otro equipo tomó la sesión o un administrador la cerró, aquí se sale.
  useEffect(() => {
    let activo = true;
    const latir = async () => {
      try {
        const r = await latirSesion();
        if (!activo) return;
        if (r.estado === "sin-migracion") { clearInterval(h); return; }
        if (r.estado === "ocupada" || r.estado === "revocada") {
          activo = false; clearInterval(h);
          await salirLocal();
          router.replace(`/login?motivo=${r.estado === "revocada" ? "admin" : "otro"}`);
          router.refresh();
        }
      } catch { /* sin conexión: se reintenta en el siguiente latido */ }
    };
    const h = setInterval(latir, LATIDO_MS);
    latir();
    const alVolver = () => { if (document.visibilityState === "visible") latir(); };
    document.addEventListener("visibilitychange", alVolver);
    return () => { activo = false; clearInterval(h); document.removeEventListener("visibilitychange", alVolver); };
  }, [router]);

  const salir = async () => { await dejarSesion(); await salirLocal(); router.replace("/login"); router.refresh(); };
  const ruta = rutaDe(path);

  return (
    <div className="min-h-screen flex flex-col">
      <CamposDecimales />
      <header className="h-12 flex items-center gap-3 px-3 text-white" style={{ background: "var(--barra)" }}>
        <button className="sm:hidden text-xl relative" onClick={() => setMenuMovil((v) => !v)} aria-label={pendientesAgenda > 0 ? `Menú (Agenda: ${textoAvisoAgenda})` : "Menú"}>☰
          {pendientesAgenda + noLeidosChat > 0 && <span className="absolute -top-1 -right-2 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-4 text-center">{pendientesAgenda + noLeidosChat}</span>}</button>
        <Link href="/" className="font-semibold tracking-wide flex items-center gap-2">
          <img src="/logo-sistema.svg" alt="" width={24} height={24} className="shrink-0" />{NOMBRE_SISTEMA}</Link>
        <span className="flex-1 truncate text-lg">{usuario}</span>
        {soloConsulta
          ? <span className="text-xs px-2 py-0.5 rounded bg-white/20" title="Tu usuario puede ver todo, pero no vender ni modificar">Solo consulta</span>
          : <MenuNuevo rol={rol} />}
        <MenuCuenta nombre={usuario} rol={rol} onSalir={salir} />
      </header>
      <div className="h-8 flex items-center px-4 text-sm text-white" style={{ background: "var(--acento)" }}>
        {ruta.length ? ruta.map((r, i) => <span key={i}>{i > 0 && " › "}{r}</span>) : "Inicio"}
      </div>

      <div className="flex flex-1 min-h-0">
        <nav
          className={`${menuMovil ? "block" : "hidden"} sm:block w-56 shrink-0 text-sm absolute sm:static z-20 h-[calc(100vh-5rem)] sm:h-auto overflow-y-auto`}
          style={{ background: "var(--menu)", color: "var(--menu-texto)" }}
        >
          {MENU.map((g) => {
            const activo = ruta[0] === g.texto;
            const contenido = (
              <span className="flex items-center gap-3 px-4 py-2.5">
                <span className="w-5 flex justify-center opacity-90 shrink-0"><IconoDeMenu nombre={g.icono} /></span>
                <span className="flex-1">{g.texto}</span>
                {g.href === "/chat" && noLeidosChat > 0 && (
                  <span title={`${noLeidosChat} mensaje${noLeidosChat === 1 ? "" : "s"} sin leer`}
                    className="min-w-5 h-5 px-1.5 rounded-full text-[11px] font-bold grid place-items-center bg-red-500 text-white">{noLeidosChat}</span>
                )}
                {g.href === "/agenda" && (pendientesAgenda > 0 || avisos.hoy > 0) && (
                  <span title={textoAvisoAgenda} aria-label={`Agenda: ${textoAvisoAgenda}`}
                    className={`min-w-5 h-5 px-1.5 rounded-full text-[11px] font-bold grid place-items-center ${pendientesAgenda > 0 ? "bg-red-500 text-white" : "bg-white/20 text-white"}`}>
                    {pendientesAgenda > 0 ? pendientesAgenda : avisos.hoy}</span>
                )}
              </span>
            );
            return (
              <div key={g.texto}>
                {g.href ? (
                  <Link href={g.href} style={activo ? { background: "var(--menu-activo)" } : undefined} className="block hover:bg-white/5">{contenido}</Link>
                ) : (
                  <button onClick={() => setAbierto(abierto === g.texto ? null : g.texto)}
                    style={activo ? { background: "var(--menu-activo)" } : undefined}
                    className="w-full text-left hover:bg-white/5" aria-expanded={abierto === g.texto}>
                    {contenido}
                  </button>
                )}
                {g.items && abierto === g.texto && (
                  <div style={{ background: "#e9edf1", color: "var(--texto)" }}>
                    {g.items.filter((it) => !soloConsulta || !SOLO_OPERACION.includes(it.href)).map((it) => (
                      <Link key={it.href} href={it.href}
                        className={`block pl-9 pr-3 py-2 hover:bg-white ${path.startsWith(it.href) ? "font-semibold bg-white" : ""}`}>
                        » {it.texto}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <main className="flex-1 min-w-0 overflow-x-hidden">{children}</main>
      </div>
    </div>
  );
}
