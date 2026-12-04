/**
 * Íconos del menú lateral: SVG de línea (no emojis), heredan el color del texto.
 * Cada uno dibuja algo reconocible del módulo.
 */
const base = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8,
  strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

export type IconoMenu = "inicio" | "agenda" | "chat" | "compras" | "inventarios" | "ventas" | "finanzas" | "creditos" | "reportes" | "configuracion";

const DIBUJOS: Record<IconoMenu, React.ReactNode> = {
  // Casa
  inicio: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h5v-6h4v6h5V9.5" /></>,
  // Calendario
  agenda: <><rect x="3" y="4.5" width="18" height="16" rx="2" /><path d="M3 9.5h18M8 2.5v4M16 2.5v4" /><path d="M7.5 13.5h2M11 13.5h2M14.5 13.5h2M7.5 17h2M11 17h2" /></>,
  // Globo de conversación
  chat: <><path d="M20 11.5a7.5 7.5 0 0 1-11.2 6.5L4 19.5l1.4-4.3A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01" strokeWidth="2.6" /></>,
  // Carrito de compras
  compras: <><path d="M2.5 3.5h2.2l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1l1.8-7.3H6" /><circle cx="9.5" cy="20" r="1.4" /><circle cx="17" cy="20" r="1.4" /></>,
  // Caja de inventario
  inventarios: <><path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5v-9Z" /><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9" /><path d="m7.8 5.3 8.4 4.5" /></>,
  // Etiqueta de precio
  ventas: <><path d="M3 12.6V4.5A1.5 1.5 0 0 1 4.5 3h8.1a1.5 1.5 0 0 1 1.06.44l7 7a1.5 1.5 0 0 1 0 2.12l-8.1 8.1a1.5 1.5 0 0 1-2.12 0l-7-7A1.5 1.5 0 0 1 3 12.6Z" /><circle cx="8" cy="8" r="1.6" /></>,
  // Billetera
  finanzas: <><path d="M4 6.5h14.5A1.5 1.5 0 0 1 20 8v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19V6.5Z" /><path d="M4 6.5 15.5 3.2A1 1 0 0 1 16.8 4.2V6.5" /><path d="M20 11h-4a2 2 0 0 0 0 4h4" /><circle cx="16.2" cy="13" r=".6" fill="currentColor" /></>,
  // Documento con signo de pesos (estados de cuenta y facturas)
  creditos: <><path d="M14 2.5H6.5A1.5 1.5 0 0 0 5 4v16a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 20V7.5L14 2.5Z" /><path d="M14 2.5v5h5" /><path d="M13.5 11.2c-.4-.6-1-.9-1.8-.9-1 0-1.7.5-1.7 1.3 0 1.9 3.6 1 3.6 3 0 .8-.8 1.4-1.9 1.4-.8 0-1.5-.3-1.9-.9M11.8 9.5v1M11.8 16v1" /></>,
  // Gráfica de barras
  reportes: <><path d="M3.5 20.5h17" /><rect x="5" y="12" width="3" height="6.5" rx=".5" /><rect x="10.5" y="7.5" width="3" height="11" rx=".5" /><rect x="16" y="4" width="3" height="14.5" rx=".5" /></>,
  // Engrane
  configuracion: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></>,
};

export default function IconoDeMenu({ nombre }: { nombre: IconoMenu }) {
  return <svg {...base}>{DIBUJOS[nombre]}</svg>;
}
