/** 0059: agenda de envíos. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { startDb, stopDb, seed, rpc, q, key, asUser, Seed } from "./setup";

let s: Seed;
let conta: string;
beforeAll(async () => {
  await startDb(); s = await seed();
  conta = randomUUID();
  await q(`insert into auth.users (id, email) values ($1, 'conta2@ejemplo.test')`, [conta]);
  await q(`insert into perfiles (user_id, nombre, rol) values ($1, 'Contadora Ficticia', 'facturacion')`, [conta]);
}, 180_000);
afterAll(async () => { await stopDb(); });

const venta = (u: string, suc: string, alm: string) => rpc(u, "confirmar_venta", { idempotency_key: key(), sucursal_id: suc, almacen_id: alm, cliente_id: s.clienteCredito,
  partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 2, precio_unitario: 360, entregar_ahora: false }], pagos: [{ forma: "efectivo", importe: 720 }] });

describe("agenda de envíos", () => {
  it("se agenda con varias notas; todos lo ven con sus notas, aunque sean de otra sucursal", async () => {
    const a = await venta(s.cajeroA, s.sucA, s.almA), b = await venta(s.cajeroA, s.sucA, s.almA);
    const r = await rpc(s.cajeroA, "guardar_envio", { idempotency_key: key(), fecha: "2026-12-01", hora: "9:00", destino: "Pinal de Amoles", prioridad: "alta",
      sucursal_id: s.sucA, ventas: [a.venta_id, b.venta_id] });
    expect(r.numero).toBeGreaterThan(0);
    const e = (await q(`select cliente_id, creado_por, prioridad from envios where id = $1`, [r.envio_id]))[0];
    expect(e).toEqual({ cliente_id: s.clienteCredito, creado_por: s.cajeroA, prioridad: "alta" });
    // el cajero de otra sucursal lo ve con sus notas (y que falta entregar material)
    const notas = await asUser(s.cajeroB, async (c) => (await c.query(`select * from envio_notas($1)`, [[r.envio_id]])).rows);
    expect(notas.length).toBe(2);
    expect(notas[0].por_entregar).toBe(true);
    expect((await asUser(conta, async (c) => (await c.query(`select id from envios`)).rows)).length).toBe(1);
  });

  it("basta el día y el destino; cambia de estado y queda en historial", async () => {
    await expect(rpc(s.cajeroB, "guardar_envio", { idempotency_key: key(), fecha: "2026-12-02", destino: " " })).rejects.toThrow(/destino/);
    const r = await rpc(s.cajeroB, "guardar_envio", { idempotency_key: key(), fecha: "2026-12-02", destino: "Jalpan" });   // basta día y destino
    await rpc(s.cajeroB, "cambiar_estado_envio", { envio_id: r.envio_id, estado: "en_ruta" });
    await rpc(s.cajeroA, "cambiar_estado_envio", { envio_id: r.envio_id, estado: "entregado", recibio: "Encargado de obra" });
    expect((await q(`select estado, recibio, entregado_por from envios where id = $1`, [r.envio_id]))[0]).toEqual({ estado: "entregado", recibio: "Encargado de obra", entregado_por: s.cajeroA });
    await expect(rpc(s.cajeroA, "guardar_envio", { id: r.envio_id, idempotency_key: key(), fecha: "2026-12-02", destino: "X", contenido: "y" })).rejects.toThrow(/ya no se edita/);
    await expect(rpc(s.cajeroA, "cambiar_estado_envio", { envio_id: r.envio_id, estado: "cancelado" })).rejects.toThrow(/motivo/);
    const h = await asUser(s.cajeroA, async (c) => (await c.query(`select accion from historial_envio($1)`, [r.envio_id])).rows);
    expect(h.map((x) => x.accion)).toEqual(["crear", "estado", "estado"]);
  });

  it("Contabilidad lo ve pero no agenda", async () => {
    await expect(rpc(conta, "guardar_envio", { idempotency_key: key(), fecha: "2026-12-03", destino: "Landa", contenido: "x" })).rejects.toThrow(/solo consulta/);
  });
});


describe("envío por programar desde la venta (0067)", () => {
  it("venta con material pendiente crea un envío sin día; al ponerle día queda programado; contado entregado no crea nada", async () => {
    const pend = await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, cliente_id: s.clienteCredito,
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 2, precio_unitario: 360, entregar_ahora: false }], pagos: [{ forma: "efectivo", importe: 720 }] });
    const env = await q(`select e.* from envios e join envio_ventas ev on ev.envio_id = e.id where ev.venta_id = $1`, [pend.venta_id]);
    expect(env).toHaveLength(1);
    expect(env[0].estado).toBe("por_programar");
    expect(env[0].fecha).toBeNull();
    const ya = await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 1, precio_unitario: 360 }], pagos: [{ forma: "efectivo", importe: 360 }] });
    expect((await q(`select count(*)::int n from envio_ventas where venta_id = $1`, [ya.venta_id]))[0].n).toBe(0);
    await rpc(s.cajeroA, "guardar_envio", { id: env[0].id, idempotency_key: key(), fecha: "2026-12-10", destino: "Landa de Matamoros", ventas: [pend.venta_id] });
    expect((await q(`select estado, fecha::text from envios where id = $1`, [env[0].id]))[0]).toEqual({ estado: "programado", fecha: "2026-12-10" });
  });

  it("si la venta se cancela, su envío pendiente se cancela", async () => {
    const v = await rpc(s.admin, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, cliente_id: s.clienteCredito,
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 1, precio_unitario: 360, entregar_ahora: false }], pagos: [{ forma: "efectivo", importe: 360 }] });
    await asUser(s.admin, (c) => c.query(`select public.cancelar_venta($1, 'Prueba')`, [v.venta_id]));
    expect((await q(`select e.estado from envios e join envio_ventas ev on ev.envio_id = e.id where ev.venta_id = $1`, [v.venta_id]))[0].estado).toBe("cancelado");
  });
});
