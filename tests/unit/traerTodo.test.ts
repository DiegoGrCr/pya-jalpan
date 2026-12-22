import { describe, it, expect } from "vitest";
import { traerTodo } from "@/lib/supabase/todo";

const tabla = (n: number) => { let llamadas = 0; return { llamadas: () => llamadas,
  consulta: () => ({ range: async (a: number, b: number) => { llamadas++; return { data: Array.from({ length: n }, (_, i) => i).slice(a, b + 1), error: null }; } }) }; };

describe("traerTodo", () => {
  it.each([[0, 1], [999, 1], [1000, 2], [2345, 3]])("trae %i renglones en %i consultas, sin repetir ni saltar", async (n, veces) => {
    const t = tabla(n), r = await traerTodo<number>(t.consulta);
    expect(r.data).toEqual(Array.from({ length: n }, (_, i) => i));
    expect(t.llamadas()).toBe(veces);
  });
  it("si una parte falla devuelve el error, no datos incompletos", async () => {
    let i = 0;
    const r = await traerTodo(() => ({ range: async () => i++ ? { data: null, error: { message: "falla" } } : { data: Array(1000).fill(1), error: null } }));
    expect(r).toEqual({ data: [], error: { message: "falla" } });
  });
});
