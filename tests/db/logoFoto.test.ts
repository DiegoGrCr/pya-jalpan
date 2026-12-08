/** 0076: logo por sucursal y foto de perfil. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, asUser, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });
const IMG = "data:image/png;base64,iVBORw0KGgo=";
const vacio = (uid: string, fn: string, p: object) => asUser(uid, (c) => c.query(`select public.${fn}($1::jsonb)`, [JSON.stringify(p)]));

describe("logo de sucursal y foto de usuario", () => {
  it("solo administración cambia el logo de la sucursal", async () => {
    await vacio(s.admin, "guardar_logo_sucursal", { sucursal_id: s.sucA, logo: IMG });
    expect((await q(`select logo from sucursales where id = $1`, [s.sucA]))[0].logo).toBe(IMG);
    await expect(vacio(s.cajeroA, "guardar_logo_sucursal", { sucursal_id: s.sucA, logo: null })).rejects.toThrow(/permiso/);
    await expect(vacio(s.admin, "guardar_logo_sucursal", { sucursal_id: s.sucA, logo: "no-es-imagen" })).rejects.toThrow(/logo_check/);
  });

  it("cada quien cambia su foto; no la de otro", async () => {
    await vacio(s.cajeroA, "cambiar_foto_usuario", { user_id: s.cajeroA, foto: IMG });
    expect((await q(`select foto from perfiles where user_id = $1`, [s.cajeroA]))[0].foto).toBe(IMG);
    await expect(vacio(s.cajeroA, "cambiar_foto_usuario", { user_id: s.cajeroB, foto: IMG })).rejects.toThrow(/propia foto/);
    await vacio(s.admin, "cambiar_foto_usuario", { user_id: s.cajeroA, foto: null });
    expect((await q(`select foto from perfiles where user_id = $1`, [s.cajeroA]))[0].foto).toBeNull();
    void rpc;
  });
});
