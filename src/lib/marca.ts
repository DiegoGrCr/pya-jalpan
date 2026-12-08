/**
 * Marca del sistema: «PyA Jalpan». El logotipo son cuatro azulejos con junta colocados en diagonal,
 * como un piso (public/logo.svg, public/logo-sistema.svg y los íconos de public/icons).
 * El nombre y los logos que salen en tickets y documentos se configuran en Configuración › Empresa.
 * Se puede cambiar sin tocar el código con NEXT_PUBLIC_NOMBRE_SISTEMA (Vercel).
 */
export const NOMBRE_SISTEMA = process.env.NEXT_PUBLIC_NOMBRE_SISTEMA || "PyA Jalpan";
export const DESCRIPCION_SISTEMA = "Inventarios, ventas, punto de venta, finanzas y facturación";
export const COLOR_TEMA = "#0b2f2c";
