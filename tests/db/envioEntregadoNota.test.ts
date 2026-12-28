/** 0092: marcar un envío «Entregado» entrega el material de sus notas; al volver a programarlo se deshace. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { startDb, stopDb, seed, rpc, q, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const renglon = (cantidad: number, entregar_ahora: boolean, partida_id?: string) =>
  ({ partida_id, producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad, precio_unitario: 360, entregar_ahora });
const vender = async (...partidas: ReturnType<typeof renglon>[]) => (await rpc(s.admin, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
  cliente_id: s.clienteCredito, partidas, pagos: [{ forma: "efectivo", importe: partidas.reduce((a, p) => a + p.cantidad * 360, 0) }] })).venta_id as string;
const agendar = async (...ventas: string[]) => (await rpc(s.admin, "guardar_envio", { idempotency_key: key(), fecha: "2026-12-30", destino: "Jalpan", ventas })).envio_id as string;
const estado = (envio_id: string, e: string) => rpc(s.cajeroA, "cambiar_estado_envio", { envio_id, estado: e, motivo: "x" });
const partidas = (v: string) => q(`select id, cantidad_entregada::float e from venta_partidas where venta_id = $1 order by renglon`, [v]);
const entregado = async (v: string) => (await partidas(v)).map((x) => x.e);
const envios = async (v: string) => (await q(`select e.estado from envios e join envio_ventas ev on ev.envio_id = e.id where ev.venta_id = $1 order by e.numero`, [v])).map((x) => x.estado);

describe("envío entregado (0092)", () => {
  it("entrega todas sus notas; al volver a programar regresa solo lo que entregó el envío", async () => {
    const a = await vender(renglon(1, true), renglon(2, false)), b = await vender(renglon(3, false));
    const e = await agendar(a, b);
    await estado(e, "en_ruta");
    expect(await entregado(a)).toEqual([1, 0]);
    expect((await estado(e, "entregado")).notas_entregadas).toBe(2);
    expect([await entregado(a), await entregado(b)]).toEqual([[1, 2], [3]]);
    await estado(e, "entregado");   // repetirlo no pierde lo que se puede deshacer
    await estado(e, "programado");
    expect([await entregado(a), await entregado(b)]).toEqual([[1, 0], [0]]);
    expect(await envios(a)).toEqual(["programado"]);
  });

  it("nota en dos envíos: se marca hasta que llega el último", async () => {
    const v = await vender(renglon(4, false));
    const e1 = await agendar(v), e2 = await agendar(v);
    expect((await estado(e1, "entregado")).notas_entregadas).toBe(0);
    expect(await entregado(v)).toEqual([0]);
    await estado(e2, "entregado");
    expect(await entregado(v)).toEqual([4]);
  });

  it("material agregado por entregar después del envío vuelve a salir en la Agenda", async () => {
    const v = await vender(renglon(1, false));
    await estado(await agendar(v), "entregado");
    await rpc(s.admin, "editar_venta", { idempotency_key: key(), venta_id: v, partidas: [renglon(1, true, (await partidas(v))[0].id), renglon(2, false)] });
    expect(await envios(v)).toEqual(["entregado", "por_programar"]);
  });

  it("no toca notas canceladas, y la migración pone al día los envíos ya entregados", async () => {
    const v = await vender(renglon(2, false)), c = await vender(renglon(1, false));
    const e = await agendar(v, c);
    await rpc(s.admin, "cancelar_venta", { venta_id: c, motivo: "prueba", reembolso: "ninguno" }).catch(() => q(`update ventas set estado = 'cancelada' where id = $1`, [c]));
    await q(`update envios set estado = 'entregado' where id = $1`, [e]);   // como quedaban antes
    const sql = readFileSync("supabase/migrations/20261228000092_envio_entregado_marca_nota.sql", "utf8");
    await q(sql); await q(sql);
    expect([await entregado(v), await entregado(c)]).toEqual([[2], [0]]);
  });
});
