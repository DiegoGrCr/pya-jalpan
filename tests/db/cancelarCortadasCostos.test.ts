/** 0089: cancelar ventas cuyo pago ya está en un corte cerrado, y costos solo con permiso. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, key, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

type Pago = { forma: string; importe: number };
const vender = async (pagos: Pago[] = [{ forma: "efectivo", importe: 1000 }]) => (await rpc(s.cajeroA, "confirmar_venta", {
  idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, tipo: "contado", cliente_id: s.cliente,
  partidas: [{ producto_id: s.servicio.id, unidad_venta_id: s.servicio.unidad, cantidad: 2, precio_unitario: 500 }], pagos })).venta_id as string;
const resumen = () => rpc(s.cajeroA, "corte_resumen", { sucursal_id: s.sucA });
const cerrar = async () => rpc(s.cajeroA, "cerrar_corte", { idempotency_key: key(), sucursal_id: s.sucA, efectivo_contado: (await resumen()).efectivo_esperado });
const cancelar = (id: string, devolver: boolean | null = null) =>
  asUser(s.cajeroA, (c) => c.query(`select public.cancelar_venta(p_venta => $1, p_motivo => 'Error', p_devolver => $2)`, [id, devolver]));
const como = (u: string, sql: string, p: unknown[] = []) => asUser(u, async (c) => (await c.query(sql, p)).rows);

describe("cancelar una venta ya cortada", () => {
  it("en el corte en curso funciona como siempre (sin preguntar)", async () => {
    const id = await vender();
    expect(Number((await resumen()).efectivo_esperado)).toBe(1000);
    await asUser(s.cajeroA, (c) => c.query(`select public.cancelar_venta($1, 'Error')`, [id]));
    const r = await resumen();
    expect(Number(r.efectivo_esperado)).toBe(0);
    expect(r.salidas).toEqual([]);
  });

  it("con dinero regresado: pide indicarlo, sale del corte en curso por su forma y no se resta doble en reportes", async () => {
    const id = await vender([{ forma: "efectivo", importe: 600 }, { forma: "tarjeta_debito", importe: 400 }]);
    const otra = await vender();
    const k = await cerrar();
    const antes = (await q(`select resumen::text r, efectivo_esperado e from cortes_caja where id = $1`, [k.corte_id]))[0];
    expect(Number((await resumen()).efectivo_esperado)).toBe(1600);
    await expect(cancelar(id)).rejects.toThrow(/corte de caja cerrado/);
    await cancelar(id, true);
    const r = await resumen();
    expect(Number(r.efectivo_esperado)).toBe(1000);
    expect(r.salidas.map((x: Pago & { concepto: string }) => [x.concepto, x.forma, Number(x.importe)]).sort()).toEqual([
      ["Cancelación de ventas de cortes anteriores", "efectivo", 600], ["Cancelación de ventas de cortes anteriores", "tarjeta_debito", 400]]);
    expect((await q(`select resumen::text r, efectivo_esperado e from cortes_caja where id = $1`, [k.corte_id]))[0]).toEqual(antes);
    // reportes: la venta cancelada desaparece completa
    const mes = (await rpc(s.admin, "efectivo_mes", { sucursal_id: s.sucA })).at(-1);
    expect([Number(mes.entro), Number(mes.devuelto)]).toEqual([1000, 0]);
    const t = await rpc(s.admin, "tablero", { sucursal_id: s.sucA });
    expect([Number(t.periodo.cobrado), Number(t.periodo.devoluciones)]).toEqual([1000, 0]);
    const rc = (await rpc(s.admin, "resumen_contable", { sucursal_id: s.sucA })).sucursales[0];
    expect(rc.devoluciones.dinero).toEqual({});
    // sin dinero regresado (nota duplicada): la caja no cambia
    await cancelar(otra, false);
    expect(Number((await resumen()).efectivo_esperado)).toBe(1000);
  });

  it("si ya se le había devuelto una parte, solo sale lo que falta", async () => {
    const id = await vender();
    await cerrar();
    const p = (await q(`select id from venta_partidas where venta_id = $1`, [id]))[0].id;
    const base = Number((await resumen()).efectivo_esperado);
    await rpc(s.admin, "editar_venta", { idempotency_key: key(), venta_id: id, diferencia: "devolver", devolucion_forma: "efectivo",
      partidas: [{ partida_id: p, producto_id: s.servicio.id, unidad_venta_id: s.servicio.unidad, cantidad: 2, precio_unitario: 400 }] });
    expect(Number((await resumen()).efectivo_esperado)).toBe(base - 200);
    await cancelar(id, true);
    expect(Number((await resumen()).efectivo_esperado)).toBe(base - 1000);   // 1,000 en total, no 1,200
  });
});

describe("costos solo con permiso", () => {
  it("un cajero no los lee ni directo ni por reportes; con permiso todo sigue igual", async () => {
    await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA, tipo: "contado",
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 1, precio_unitario: 360 }], pagos: [{ forma: "efectivo", importe: 360 }] });
    for (const sql of ["select costo_promedio from productos", "select ultimo_costo from productos", "select costo_unitario from movimientos",
      "select costo_unitario_base from venta_partidas", "select * from productos"]) await expect(como(s.cajeroA, sql)).rejects.toThrow(/permission denied/);
    expect((await como(s.cajeroA, "select sku, nombre from productos")).length).toBeGreaterThan(0);
    expect(await como(s.cajeroA, "select * from costos_productos($1::uuid[])", [[s.piso.id]])).toEqual([]);
    expect(await como(s.cajeroA, "select * from costos_movimientos($1)", [s.piso.id])).toEqual([]);

    const costoDe = async (u: string) => (await como(u, `select sum(costo) c from reporte_ventas('{}')`))[0].c;
    const costoPartidas = async (u: string) => (await como(u, `select sum(costo) c from reporte_ventas_partidas('{}')`))[0].c;
    expect(await costoDe(s.cajeroA)).toBeNull();
    expect(await costoPartidas(s.cajeroA)).toBeNull();
    expect(Number(await costoDe(s.admin))).toBe(216);          // 1.44 m² × 150
    expect(Number(await costoPartidas(s.admin))).toBe(216);
    const ex = (u: string) => como(u, `select costo::float c from existencias_consulta('{"texto":"PIS-001"}')`);
    expect((await ex(s.cajeroA))[0].c).toBe(0);
    expect((await ex(s.admin))[0].c).toBe(150);
    expect(Number((await rpc(s.admin, "resumen_contable", { sucursal_id: s.sucA })).sucursales[0].costo)).toBe(216);
    await expect(rpc(s.cajeroA, "tablero", {})).resolves.toBeTruthy();
    // quien recibe mercancía ve el último costo del producto que recibe, no el listado completo
    expect(await como(s.almacenista, "select * from costos_productos($1::uuid[])", [[s.piso.id]])).toHaveLength(1);
    expect(await como(s.almacenista, "select * from costos_productos()")).toEqual([]);
  });

  it("toda columna nueva de estas tablas queda legible (menos los costos)", async () => {
    const r = await q(`select table_name || '.' || column_name c from information_schema.columns where table_schema = 'public'
      and table_name in ('productos','movimientos','venta_partidas') and not has_column_privilege('authenticated', 'public.' || table_name, column_name, 'select') order by 1`);
    expect(r.map((x) => x.c)).toEqual(["movimientos.costo_unitario", "productos.costo_promedio", "productos.ultimo_costo", "venta_partidas.costo_unitario_base"]);
  });
});
