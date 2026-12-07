/** Script de reinicio de datos de prueba: borra la operación y deja solo al usuario propietario. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { startDb, stopDb, seed, rpc, key, q, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

// El correo de la línea v_correo se sustituye en cada prueba (la copia local puede traer uno escrito)
const script = readFileSync("supabase/scripts/reiniciar_datos_prueba.sql", "utf8").replace(/v_correo text := '[^']*'/, "v_correo text := 'ESCRIBE_AQUI_TU_CORREO'");
const scriptSucursales = readFileSync("supabase/scripts/reiniciar_sucursales.sql", "utf8");

describe("reiniciar datos de prueba", () => {
  it("con un correo que no es el del propietario no borra nada", async () => {
    await rpc(s.cajeroA, "confirmar_venta", { idempotency_key: key(), sucursal_id: s.sucA, almacen_id: s.almA,
      partidas: [{ producto_id: s.piso.id, unidad_venta_id: s.piso.caja, cantidad: 1, precio_unitario: 360 }], pagos: [{ forma: "efectivo", importe: 360 }] });
    await q(`insert into mensajes (canal, texto, autor_id) values ('general', 'Hola', $1)`, [s.cajeroA]);
    const correoCajero = `${s.cajeroA}@ejemplo.test`;
    await expect(q(script.replace("ESCRIBE_AQUI_TU_CORREO", correoCajero))).rejects.toThrow(/no es el del usuario propietario/);
    await q("rollback").catch(() => {});
    expect(Number((await q(`select count(*) n from ventas`))[0].n)).toBe(1);
    expect(Number((await q(`select count(*) n from perfiles`))[0].n)).toBeGreaterThan(1);
    // Sucursales: con ventas todavía no borra nada
    await expect(q(scriptSucursales)).rejects.toThrow(/Todavía hay datos de operación \(ventas/);
    await q("rollback").catch(() => {});
    expect(Number((await q(`select count(*) n from sucursales`))[0].n)).toBeGreaterThan(0);
  });

  it("con el correo del propietario deja la base en blanco y solo su usuario", async () => {
    await q(script.replace("ESCRIBE_AQUI_TU_CORREO", `${s.admin}@ejemplo.test`.toUpperCase()));
    const [c] = await q(`select (select count(*) from ventas)::int ventas, (select count(*) from mensajes)::int mensajes,
      (select count(*) from perfiles)::int perfiles, (select count(*) from auth.users)::int usuarios,
      (select count(*) from clientes)::int clientes, (select count(*) from usuario_sucursales where user_id <> $1)::int otras_suc,
      (select bool_and(propietario) from perfiles) propietario`, [s.admin]);
    expect(c).toEqual({ ventas: 0, mensajes: 0, perfiles: 1, usuarios: 1, clientes: 1, otras_suc: 0, propietario: true });
  });

  it("después borra las sucursales y se pueden volver a crear con sus series", async () => {
    await q(scriptSucursales);
    const [c] = await q(`select (select count(*) from sucursales)::int suc, (select count(*) from almacenes)::int alm,
      (select count(*) from cajas)::int cajas, (select count(*) from series)::int series`);
    expect(c).toEqual({ suc: 0, alm: 0, cajas: 0, series: 0 });
    const r = await rpc(s.admin, "crear_sucursal", { codigo: "M", nombre: "Matriz" });
    expect(r.codigo).toBe("M");
    const [d] = await q(`select (select count(*) from almacenes)::int alm, (select count(*) from cajas)::int cajas,
      (select count(*) from series where prefijo = 'MV')::int serie_venta, (select count(*) from usuario_sucursales)::int asignaciones`);
    expect(d).toEqual({ alm: 1, cajas: 1, serie_venta: 1, asignaciones: 1 });
  });
});
