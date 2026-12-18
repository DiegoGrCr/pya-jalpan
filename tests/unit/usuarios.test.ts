import { describe, it, expect } from "vitest";
import { elegirSucursal } from "@/lib/usuarios";

describe("sucursal de inicio al capturar", () => {
  it("la predeterminada si es de las del usuario; si no, la primera", () => {
    expect(elegirSucursal(["a", "b", "c"], "b")).toBe("b");
    expect(elegirSucursal(["a", "b", "c"], null)).toBe("a");
    expect(elegirSucursal(["a", "b"], "z")).toBe("a");
    expect(elegirSucursal([], "z")).toBe("");
  });
});
