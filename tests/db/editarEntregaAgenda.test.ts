/** 0091: al editar la nota vale «Entregado / Por entregar» y el pendiente de la Agenda se quita solo. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const renglon = (cantidad: number, entregar_ahora: boolean, partida_id?: string) =>
  ({ partida_id, producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad, precio_unitario: 360, entregar_ahora });
const vender = async (...partidas: ReturnType<typeof renglon>[]) => {
  const v = await rpc(s.admin, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, cliente_id: s.clienteCredito,
    partidas, pagos: [{ forma: "efectivo", importe: partidas.reduce((a, p) => a + p.cantidad * 360, 0) }] });
  return v.venta_id as string;
};
const partidas = (v: string) => q(`select id, cantidad::float c, cantidad_entregada::float e from venta_partidas where venta_id = $1 order by renglon`, [v]);
const envios = async (v: string) => (await q(`select e.estado from envios e join envio_ventas ev on ev.envio_id = e.id where ev.venta_id = $1 order by e.numero`, [v])).map((x) => x.estado);
const editar = (v: string, p: ReturnType<typeof renglon>[]) => rpc(s.admin, "editar_venta", { idempotency_key: key(), venta_id: v, partidas: p, diferencia: "saldo_favor" });

describe("editar la entrega de una nota (0091)", () => {
  it("de «por entregar» a «entregado»: se entrega y sale de la Agenda; de regreso vuelve a salir", async () => {
    const v = await vender(renglon(2, false));
    expect(await envios(v)).toEqual(["por_programar"]);
    const [p] = await partidas(v);
    await editar(v, [renglon(2, true, p.id)]);
    expect((await partidas(v))[0].e).toBe(2);
    expect(await envios(v)).toEqual(["cancelado"]);
    await editar(v, [renglon(2, false, p.id)]);
    expect((await partidas(v))[0].e).toBe(0);
    expect(await envios(v)).toEqual(["cancelado", "por_programar"]);
  });

  it("si queda otro renglón pendiente el envío sigue; al quitar ese renglón se va", async () => {
    const v = await vender(renglon(1, false), renglon(3, false));
    const [a, b] = await partidas(v);
    await editar(v, [renglon(1, true, a.id), renglon(3, false, b.id)]);
    expect(await envios(v)).toEqual(["por_programar"]);
    await editar(v, [renglon(1, true, a.id)]);
    expect(await envios(v)).toEqual(["cancelado"]);
  });

  it("subir la cantidad de algo entregado no crea pendiente, salvo que se marque «por entregar» (solo falta lo agregado)", async () => {
    const v = await vender(renglon(1, true));
    const [p] = await partidas(v);
    await editar(v, [renglon(2, true, p.id)]);
    expect((await partidas(v))[0]).toMatchObject({ c: 2, e: 2 });
    expect(await envios(v)).toEqual([]);
    await editar(v, [renglon(3, false, p.id)]);
    expect((await partidas(v))[0]).toMatchObject({ c: 3, e: 2 });
    expect(await envios(v)).toEqual(["por_programar"]);
  });

  it("un envío que ya tiene día no se quita solo", async () => {
    const v = await vender(renglon(2, false));
    const id = (await q(`select envio_id from envio_ventas where venta_id = $1`, [v]))[0].envio_id;
    await rpc(s.admin, "guardar_envio", { id, idempotency_key: key(), fecha: "2026-12-30", destino: "Jalpan", ventas: [v] });
    await editar(v, [renglon(2, true, (await partidas(v))[0].id)]);
    expect(await envios(v)).toEqual(["programado"]);
  });
});
