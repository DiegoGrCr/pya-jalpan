/**
 * Marca del sistema: «PyA Jalpan». El logotipo es el de la empresa (public/logo-sistema.png, que se pinta
 * con components/LogoSistema para que su fondo siga el tema; pestaña y celular: src/app/icon.png y public/icons).
 * El nombre y los logos que salen en tickets y documentos se configuran en Configuración › Empresa.
 * Se puede cambiar sin tocar el código con NEXT_PUBLIC_NOMBRE_SISTEMA (Vercel).
 */
export const NOMBRE_SISTEMA = process.env.NEXT_PUBLIC_NOMBRE_SISTEMA || "PyA Jalpan";
/** Nombre completo de la empresa: barra de arriba e inicio de sesión (el corto es para la pestaña y el celular) */
export const NOMBRE_EMPRESA = "Pisos y Azulejos de Jalpan";
export const DESCRIPCION_SISTEMA = "Inventarios, ventas, punto de venta, finanzas y facturación";
export const COLOR_TEMA = "#0b2f2c";
