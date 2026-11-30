/** 0062: catálogos en PDF por marca o proveedor. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

describe("catalogos", () => {
  it("se registra por marca, todos lo ven, solo con permiso se sube y se borra", async () => {
    const m = (await q(`insert into marcas (nombre) values ('Marca Catálogo Ficticia') returning id`))[0].id;
    await expect(rpc(s.cajeroA, "guardar_catalogo", { marca_id: m, titulo: "Catálogo 2026", ruta: "x/a.pdf" })).rejects.toThrow(/permiso/);
    await expect(rpc(s.admin, "guardar_catalogo", { titulo: "Sin dueño", ruta: "x/b.pdf" })).rejects.toThrow(/marca o el proveedor/);
    await expect(rpc(s.admin, "guardar_catalogo", { marca_id: m, titulo: "Imagen", ruta: "x/c.jpg" })).rejects.toThrow(/PDF/);
    const r = await rpc(s.admin, "guardar_catalogo", { marca_id: m, titulo: "Catálogo 2026", ruta: `${m}/cat.pdf`, tamano: 1234 });
    const vistos = await asUser(s.cajeroB, async (c) => (await c.query(`select titulo from catalogos`)).rows);
    expect(vistos.map((x) => x.titulo)).toEqual(["Catálogo 2026"]);
    await expect(asUser(s.cajeroA, async (c) => (await c.query(`select borrar_catalogo($1)`, [r.catalogo_id])).rows)).rejects.toThrow(/permiso/);
    const ruta = await asUser(s.admin, async (c) => (await c.query(`select borrar_catalogo($1) r`, [r.catalogo_id])).rows[0].r);
    expect(ruta).toBe(`${m}/cat.pdf`);
    expect((await q(`select count(*)::int n from catalogos`))[0].n).toBe(0);
  });

  it("también se guarda solo con un enlace (sin archivo)", async () => {
    const m = (await q(`insert into marcas (nombre) values ('Marca Enlace Ficticia') returning id`))[0].id;
    await expect(rpc(s.admin, "guardar_catalogo", { marca_id: m, titulo: "Sin nada" })).rejects.toThrow(/PDF o pega el enlace/);
    await expect(rpc(s.admin, "guardar_catalogo", { marca_id: m, titulo: "Mal", url: "ftp://x" })).rejects.toThrow(/https/);
    const r = await rpc(s.admin, "guardar_catalogo", { marca_id: m, titulo: "Catálogo en línea", url: "https://ejemplo.test/catalogo.pdf" });
    expect((await q(`select ruta, url from catalogos where id = $1`, [r.catalogo_id]))[0]).toEqual({ ruta: null, url: "https://ejemplo.test/catalogo.pdf" });
  });
});
