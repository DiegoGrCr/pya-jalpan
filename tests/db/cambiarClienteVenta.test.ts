/** 0088: cambiar el cliente de una venta (p. ej. capturada a Público en general por error) y dejarla por cobrar. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

/** Venta de contado pagada en efectivo (con cambio); sin cliente = Público en general */
const vender = async (cajas = 1, user = s.cajeroA, suc = s.sucA, alm = s.almA, cliente?: string) => (await rpc(user, "confirmar_venta", {
  idempotency_key: key(), sucursal_id: suc, almacen_id: alm, tipo: "contado", ...(cliente ? { cliente_id: cliente } : {}),
  partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: cajas, precio_unitario: 360 }],
  pagos: [{ forma: "efectivo", importe: 360 * cajas + 40 }],
})).venta_id as string;
const venta = async (id: string) => (await q(`select v.tipo, v.con_abono, v.total::float, v.pagado::float, v.saldo::float, v.cambio::float,
  v.vencimiento::text, (v.fecha at time zone 'America/Mexico_City')::date::text dia, c.nombre cliente,
  (select count(*)::int from venta_pagos where venta_id = v.id) pagos from ventas v join clientes c on c.id = v.cliente_id where v.id = $1`, [id]))[0];

describe("cambiar_cliente_venta", () => {
  it("Público en general pagada → cliente a crédito: quita el pago, deja todo el saldo y vence según sus días", async () => {
    const id = await vender();
    expect(await venta(id)).toMatchObject({ tipo: "contado", pagado: 360, saldo: 0, cambio: 40, pagos: 1 });
    const r = await rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: id, cliente_id: s.clienteCredito, por_cobrar: "credito" });
    expect(Number(r.pagos_quitados)).toBe(360);
    const v = await venta(id);
    expect(v).toMatchObject({ tipo: "credito", con_abono: false, pagado: 0, saldo: 360, cambio: 0, pagos: 0, cliente: "Constructora Ficticia" });
    const esperado = new Date(`${v.dia}T12:00:00Z`); esperado.setUTCDate(esperado.getUTCDate() + 30);
    expect(v.vencimiento).toBe(esperado.toISOString().slice(0, 10));
    const b = await q(`select antes, despues from bitacora where entidad = 'ventas' and entidad_id = $1 and accion = 'cliente'`, [id]);
    expect(b).toHaveLength(1);
    expect(b[0].antes.pagos).toHaveLength(1);
    expect(b[0].despues).toMatchObject({ cliente: "CONSTRUCTORA FICTICIA", tipo: "credito", por_cobrar: "credito" });
    // después se puede registrar lo que sí dejó
    await rpc(s.cajeroA, "registrar_pago_venta", { idempotency_key: key(), venta_id: id, forma: "efectivo", importe: 100 });
    expect(await venta(id)).toMatchObject({ pagado: 100, saldo: 260 });
  });

  it("con saldo pendiente (contado con abono) y solo cambiar el cliente", async () => {
    const a = await vender();
    await rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: a, cliente_id: s.cliente, por_cobrar: "pendiente" });
    expect(await venta(a)).toMatchObject({ tipo: "contado", con_abono: true, saldo: 360, pagos: 0, vencimiento: null, cliente: "Cliente Ejemplo" });

    const b = await vender();
    await rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: b, cliente_id: s.clienteCredito });
    expect(await venta(b)).toMatchObject({ tipo: "contado", con_abono: false, saldo: 0, pagado: 360, pagos: 1, cliente: "Constructora Ficticia" });
    // ya es del cliente: ahora pasarla a crédito sin cambiarlo
    await rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: b, por_cobrar: "credito" });
    expect(await venta(b)).toMatchObject({ tipo: "credito", saldo: 360, pagos: 0, cliente: "Constructora Ficticia" });
    // a crédito con un cliente sin límite de crédito: no (a «pendiente» sí)
    const c = await vender();
    await expect(rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: c, cliente_id: s.cliente, por_cobrar: "credito" })).rejects.toThrow(/límite de crédito/);
    await expect(rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: b })).rejects.toThrow(/nada que cambiar/);
  });

  it("validaciones: cliente registrado, sucursal, límite de crédito y venta cerrada", async () => {
    const id = await vender();
    await expect(rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: id, por_cobrar: "credito" })).rejects.toThrow(/elige o da de alta/);
    await expect(rpc(s.cajeroB, "cambiar_cliente_venta", { venta_id: id, cliente_id: s.cliente, por_cobrar: "credito" })).rejects.toThrow(/No puedes modificar/);
    const grande = await vender(30);   // 10,800 > límite de 10,000
    await expect(rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: grande, cliente_id: s.clienteCredito, por_cobrar: "credito" })).rejects.toThrow(/límite de crédito/);
    expect(await venta(grande)).toMatchObject({ tipo: "contado", pagos: 1 });   // no cambió nada
    await asUser(s.cajeroA, (x) => x.query(`select public.cerrar_venta($1)`, [id]));
    await expect(rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: id, cliente_id: s.cliente })).rejects.toThrow(/cerrada/);
  });

  it("no quita pagos que ya entraron en un corte de caja cerrado", async () => {
    const id = await vender();
    await rpc(s.cajeroA, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: 0 });
    await expect(rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: id, cliente_id: s.cliente, por_cobrar: "pendiente" })).rejects.toThrow(/corte de caja cerrado/);
    // el cliente sí se puede corregir (no toca el dinero)
    await rpc(s.cajeroA, "cambiar_cliente_venta", { venta_id: id, cliente_id: s.cliente });
    expect(await venta(id)).toMatchObject({ cliente: "Cliente Ejemplo", pagos: 1, saldo: 0 });
  });
});
