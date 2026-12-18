/** 0083: sucursal predeterminada de cada usuario (Configuración › Usuarios), la que sale al capturar. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { startDb, stopDb, seed, rpc, q, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

const marcadas = async (uid: string) =>
  (await q(`select sucursal_id from usuario_sucursales where user_id = $1 and predeterminada`, [uid])).map((x) => x.sucursal_id);

describe("sucursal predeterminada", () => {
  it("el administrador la elige entre las sucursales del usuario y la puede cambiar", async () => {
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursales: [s.sucA, s.sucB], sucursal_predeterminada: s.sucB });
    expect(await marcadas(s.cajeroA)).toEqual([s.sucB]);
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursal_predeterminada: s.sucA });
    expect(await marcadas(s.cajeroA)).toEqual([s.sucA]);
  });

  it("sin la clave se conserva; con null o vacío se quita", async () => {
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, nombre: "Cajero Centro" });
    expect(await marcadas(s.cajeroA)).toEqual([s.sucA]);
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursal_predeterminada: null });
    expect(await marcadas(s.cajeroA)).toEqual([]);
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursal_predeterminada: s.sucB });
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursal_predeterminada: "" });
    expect(await marcadas(s.cajeroA)).toEqual([]);
  });

  it("debe ser una de sus sucursales; al quitarle esa sucursal se va la marca", async () => {
    await expect(rpc(s.admin, "guardar_usuario", { user_id: s.cajeroB, sucursal_predeterminada: s.sucA })).rejects.toThrow(/una de las sucursales/);
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursales: [s.sucA, s.sucB], sucursal_predeterminada: s.sucB });
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursales: [s.sucA] });
    expect(await marcadas(s.cajeroA)).toEqual([]);
  });

  it("un cajero no puede cambiarla y solo ve la suya", async () => {
    await rpc(s.admin, "guardar_usuario", { user_id: s.cajeroA, sucursales: [s.sucA, s.sucB], sucursal_predeterminada: s.sucB });
    await expect(rpc(s.cajeroA, "guardar_usuario", { user_id: s.cajeroA, sucursal_predeterminada: s.sucA })).rejects.toThrow(/administrador/);
    const vistas = await asUser(s.cajeroA, async (c) =>
      (await c.query(`select user_id, sucursal_id from usuario_sucursales where predeterminada`)).rows);
    expect(vistas).toEqual([{ user_id: s.cajeroA, sucursal_id: s.sucB }]);
  });

  it("la migración se puede ejecutar otra vez sin perder las marcas", async () => {
    const sql = readFileSync("supabase/migrations/20261218000083_sucursal_predeterminada.sql", "utf8");
    await q(sql);
    expect(await marcadas(s.cajeroA)).toEqual([s.sucB]);
  });
});
