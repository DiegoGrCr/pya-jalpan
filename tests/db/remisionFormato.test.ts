/** 0081: nombre comercial y logotipo del encabezado de la remisión. */
import { beforeAll, afterAll, it, expect } from "vitest";
import { startDb, stopDb, q } from "./setup";

beforeAll(async () => { await startDb(); }, 180_000);
afterAll(async () => { await stopDb(); });

it("el logotipo del encabezado solo acepta imágenes como data URL", async () => {
  await q(`update empresa set nombre_comercial = 'Comercio de ejemplo', logo_principal = 'data:image/png;base64,AAAA' where id = 1`);
  await expect(q(`update empresa set logo_principal = 'https://ejemplo.invalid/logo.png' where id = 1`)).rejects.toThrow(/logo_principal/);
  const [e] = await q(`select nombre_comercial from empresa where id = 1`);
  expect(e.nombre_comercial).toBe("Comercio de ejemplo");
});
