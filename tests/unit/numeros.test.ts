import { describe, expect, it } from "vitest";
import { limpiarDecimal } from "@/lib/numeros";

describe("limpiarDecimal", () => {
  it("quita comas de miles, $ y espacios", () => {
    expect(limpiarDecimal("1,500")).toBe("1500");
    expect(limpiarDecimal("$ 12,345.50")).toBe("12345.50");
    expect(limpiarDecimal("1,234,567")).toBe("1234567");
  });
  it("la coma siempre es de miles, aunque se escriba letra por letra", () => {
    expect(limpiarDecimal("1,")).toBe("1");
    expect(limpiarDecimal("1,5")).toBe("15");
  });
  it("deja un solo punto y no toca números válidos", () => {
    expect(limpiarDecimal("1.2.3")).toBe("1.23");
    expect(limpiarDecimal("250.00")).toBe("250.00");
    expect(limpiarDecimal("")).toBe("");
    expect(limpiarDecimal("abc")).toBe("");
    expect(limpiarDecimal(".")).toBe("0.");
    expect(limpiarDecimal(".5")).toBe("0.5");
  });
});
