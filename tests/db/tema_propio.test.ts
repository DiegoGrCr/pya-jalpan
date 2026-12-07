/** 0070: cada usuario cambia su propio color; solo el administrador cambia el de otros. */
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { startDb, stopDb, seed, rpc, q, Seed } from "./setup";

let s: Seed;
beforeAll(async () => { await startDb(); s = await seed(); }, 180_000);
afterAll(async () => { await stopDb(); });

describe("color propio", () => {
  it("el cajero cambia el suyo pero no el de otro; el administrador cambia cualquiera", async () => {
    await rpc(s.cajeroA, "cambiar_tema_usuario", { user_id: s.cajeroA, tema: "morado" });
    expect((await q(`select tema from perfiles where user_id = $1`, [s.cajeroA]))[0].tema).toBe("morado");
    await expect(rpc(s.cajeroA, "cambiar_tema_usuario", { user_id: s.cajeroB, tema: "morado" })).rejects.toThrow(/propio color/);
    await rpc(s.admin, "cambiar_tema_usuario", { user_id: s.cajeroB, tema: "grafito" });
    expect((await q(`select tema from perfiles where user_id = $1`, [s.cajeroB]))[0].tema).toBe("grafito");
  });
});
