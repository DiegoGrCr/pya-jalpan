/**
 * Supabase entrega como máximo 1,000 renglones por consulta, aunque se pida un límite mayor y sin avisar.
 * traerTodo pide la consulta por partes hasta traer todos los renglones.
 *
 * `consulta` debe crear la consulta de nuevo en cada llamada y terminar con un orden único
 * (p. ej. .order("fecha").order("id")); si no, entre una parte y otra se podrían repetir o saltar renglones.
 */
interface Paginable { range(desde: number, hasta: number): PromiseLike<{ data: unknown; error: { message: string } | null }> }
const PARTE = 1000;

export async function traerTodo<T>(consulta: () => Paginable): Promise<{ data: T[]; error: { message: string } | null }> {
  const data: T[] = [];
  for (let i = 0; ; i += PARTE) {
    const r = await consulta().range(i, i + PARTE - 1);
    if (r.error) return { data: [], error: r.error };
    const filas = (r.data ?? []) as T[];
    for (const f of filas) data.push(f);
    if (filas.length < PARTE) return { data, error: null };
  }
}
