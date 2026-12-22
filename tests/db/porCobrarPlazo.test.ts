/** 0090: las ventas «Por cobrar» vencen al plazo del cliente o, si no tiene, a los 90 días. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const cliente = async (dias = 0) => (await q(`insert into clientes (nombre, dias_credito) values ('Cliente Frecuente Ejemplo', $1) returning id`, [dias]))[0].id as string;
const vender = async (cl: string, pagos: unknown[] = [], pendiente = true) => (await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
  tipo: "contado", pago_pendiente: pendiente, cliente_id: cl, pagos,
  partidas: [{ producto_id: s.servicio.id, unidad_venta_id: s.servicio.unidad, cantidad: 1, precio_unitario: 500 }] })).venta_id as string;
const plazo = async (v: string) => (await q(`select vencimiento - (fecha at time zone 'America/Mexico_City')::date p from ventas where id = $1`, [v]))[0].p;

describe("plazo de las ventas por cobrar", () => {
  it("90 días si el cliente no tiene plazo; el suyo si lo tiene; ninguno si pagó al momento", async () => {
    expect(await plazo(await vender(await cliente()))).toBe(90);
    expect(await plazo(await vender(await cliente(15)))).toBe(15);
    expect(await plazo(await vender(await cliente(), [{ forma: "efectivo", importe: 500 }], false))).toBeNull();
  });
  it("cambiar el plazo del cliente mueve solo sus notas con saldo", async () => {
    const cl = await cliente(), debe = await vender(cl), pagada = await vender(cl);
    await rpc(s.cajeroA, "registrar_pago_venta", { idempotency_key: key(), venta_id: pagada, forma: "efectivo", importe: 500 });
    await asUser(s.admin, (c) => c.query(`update clientes set dias_credito = 30 where id = $1`, [cl]));
    expect([await plazo(debe), await plazo(pagada)]).toEqual([30, 90]);
    await asUser(s.admin, (c) => c.query(`update clientes set dias_credito = 0 where id = $1`, [cl]));
    expect(await plazo(debe)).toBe(90);
  });
  it("una nota vencida se avisa en el tablero, pero se le puede seguir vendiendo; y al pagar juntas todo se reparte", async () => {
    const cl = await cliente(), a = await vender(cl);
    await q(`update ventas set fecha = now() - interval '100 days', vencimiento = null where id = $1`, [a]);
    expect(Number((await rpc(s.admin, "tablero", {})).capital.cxc_vencida)).toBe(500);
    const b = await vender(cl);
    await rpc(s.cajeroA, "registrar_pago_cliente", { idempotency_key: key(), cliente_id: cl, forma: "efectivo", importe: 700 });
    expect((await q(`select saldo::float s from ventas where id = any($1) order by fecha`, [[a, b]])).map((x) => x.s)).toEqual([0, 300]);
  });
  it("al pasar la nota a otro cliente toma el plazo del nuevo", async () => {
    const v = await vender(await cliente());
    await rpc(s.admin, "cambiar_cliente_venta", { venta_id: v, cliente_id: await cliente(20) });
    expect(await plazo(v)).toBe(20);
  });
});
