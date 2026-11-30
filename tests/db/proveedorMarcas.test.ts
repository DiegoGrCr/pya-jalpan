/** 0061: marcas (líneas) que maneja cada proveedor. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

describe("proveedor_marcas", () => {
  it("asigna marcas existentes y nuevas; al editar sin marcas no se pierden; se reemplazan al mandarlas", async () => {
    const m1 = (await q(`insert into marcas (nombre) values ('Marca Ficticia Uno') returning id`))[0].id;
    const r = await rpc(s.admin, "guardar_proveedor", { nombre: "Ferretera Ficticia", telefono: "4410000000", contacto: "Juan", marcas: [m1], marcas_nuevas: ["Línea Ficticia Dos", "marca ficticia uno"] });
    const marcas = async () => (await q(`select m.nombre from proveedor_marcas pm join marcas m on m.id = pm.marca_id where pm.proveedor_id = $1 order by 1`, [r.proveedor_id])).map((x) => x.nombre);
    expect(await marcas()).toEqual(["Línea Ficticia Dos", "Marca Ficticia Uno"]);
    await rpc(s.admin, "guardar_proveedor", { id: r.proveedor_id, nombre: "Ferretera Ficticia", telefono: "4419999999" });
    expect(await marcas()).toHaveLength(2);
    expect((await q(`select contacto, telefono from proveedores where id = $1`, [r.proveedor_id]))[0]).toEqual({ contacto: "Juan", telefono: "4419999999" });
    await rpc(s.admin, "guardar_proveedor", { id: r.proveedor_id, nombre: "Ferretera Ficticia", marcas: [m1] });
    expect(await marcas()).toEqual(["Marca Ficticia Uno"]);
    await expect(rpc(s.cajeroA, "guardar_proveedor", { id: r.proveedor_id, nombre: "X", marcas: [] })).rejects.toThrow(/permiso/);
  });
});
