/** 0069: chat interno y movimientos de las sucursales. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, key, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const enviar = (u: string, canal: string, texto: string) => asUser(u, (c) => c.query(`insert into mensajes (canal, texto) values ($1, $2)`, [canal, texto]));
const ver = (u: string, canal: string) => asUser(u, async (c) => (await c.query(`select texto, autor_id from mensajes where canal = $1 order by id`, [canal])).rows);
const noLeidos = (u: string) => asUser(u, async (c) => Object.fromEntries((await c.query(`select canal, no_leidos::int n from chat_no_leidos()`)).rows.map((x) => [x.canal, x.n])));

describe("chat", () => {
  it("general y de sucursal: todos leen y escriben; no leídos y marcar leído", async () => {
    await enviar(s.cajeroA, "general", "Buenos días");
    await enviar(s.cajeroB, `suc:${s.sucA}`, "¿Tienen piso 60x60?");
    expect((await ver(s.admin, "general")).map((x) => x.texto)).toEqual(["Buenos días"]);
    expect((await noLeidos(s.admin))["general"]).toBe(1);
    expect((await noLeidos(s.cajeroA))["general"]).toBe(0);        // los propios no cuentan
    await asUser(s.admin, (c) => c.query(`select chat_marcar_leido('general')`));
    expect((await noLeidos(s.admin))["general"]).toBe(0);
  });

  it("directo: solo lo ven sus dos participantes; no se escribe a nombre de otro", async () => {
    const [a, b] = [s.cajeroA, s.cajeroB].sort();
    const canal = `dm:${a}:${b}`;
    await enviar(s.cajeroA, canal, "Te paso el traspaso");
    expect(await ver(s.cajeroB, canal)).toHaveLength(1);
    expect(await ver(s.almacenista, canal)).toHaveLength(0);
    await expect(enviar(s.almacenista, canal, "Hola")).rejects.toThrow(/row-level security/);
    await expect(asUser(s.cajeroA, (c) => c.query(`insert into mensajes (canal, texto, autor_id) values ('general', 'x', $1)`, [s.cajeroB]))).rejects.toThrow(/row-level security/);
  });

  it("borrar solo los propios", async () => {
    await enviar(s.cajeroA, "general", "Me equivoqué");
    const id = (await asUser(s.cajeroA, async (c) => (await c.query(`select max(id) id from mensajes`)).rows[0].id));
    await expect(asUser(s.cajeroB, (c) => c.query(`select chat_borrar($1)`, [id]))).rejects.toThrow(/tus mensajes/);
    await asUser(s.cajeroA, (c) => c.query(`select chat_borrar($1)`, [id]));
    expect((await ver(s.admin, "general")).some((x) => x.texto === "Me equivoqué")).toBe(false);
  });

  it("movimientos: ventas y gastos de todas las sucursales, filtrables", async () => {
    await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 1, precio_unitario: 360 }], pagos: [{ forma: "efectivo", importe: 360 }] });
    await rpc(s.cajeroB, "registrar_retiro", { idempotency_key: key(), sucursal_id: s.sucB, importe: 80, concepto: "Garrafones", tipo: "gasto", categoria: "Otros", forma: "efectivo" });
    const todos = await asUser(s.cajeroA, async (c) => (await c.query(`select tipo, sucursal, usuario, texto from actividad_reciente('{}'::jsonb)`)).rows);
    expect(todos.map((x) => x.tipo)).toEqual(expect.arrayContaining(["venta", "gasto"]));
    expect(todos.find((x) => x.tipo === "gasto").usuario).toBe("Cajero Norte");
    const soloA = await asUser(s.cajeroA, async (c) => (await c.query(`select tipo from actividad_reciente($1::jsonb)`, [JSON.stringify({ sucursal_id: s.sucA })])).rows);
    expect(soloA.map((x) => x.tipo)).toEqual(["venta"]);
  });
});
