import type { SupabaseClient } from "@supabase/supabase-js";

/** Usuarios que inician sesión con nombre de usuario en lugar de correo. */
export const DOMINIO_USUARIOS = "usuarios.local";

export const ROLES = {
  administrador: "Administrador",
  gerente: "Gerente de sucursal",
  cajero: "Vendedor / cajero",
  almacenista: "Almacenista",
  facturacion: "Contabilidad / Facturación (solo consulta)",
} as const;
export type Rol = keyof typeof ROLES;

export const USUARIO_VALIDO = /^[a-z0-9][a-z0-9._-]{2,29}$/;

/** "Principal" -> "principal@usuarios.local"; un correo se deja igual. */
export function correoDeUsuario(entrada: string): string {
  const t = entrada.trim().toLowerCase();
  return t.includes("@") ? t : `${t}@${DOMINIO_USUARIOS}`;
}

/** Sucursal predeterminada del usuario (Configuración › Usuarios); null si no tiene o falta la migración 0083. */
export async function sucursalPredeterminada(sb: SupabaseClient, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const { data, error } = await sb.from("usuario_sucursales").select("sucursal_id").eq("user_id", userId).eq("predeterminada", true).maybeSingle();
  return error || !data ? null : (data as { sucursal_id: string }).sucursal_id;
}

/** La sucursal predeterminada si está entre las disponibles; si no, la primera. */
export function elegirSucursal(ids: string[], predeterminada: string | null): string {
  return predeterminada && ids.includes(predeterminada) ? predeterminada : ids[0] ?? "";
}
