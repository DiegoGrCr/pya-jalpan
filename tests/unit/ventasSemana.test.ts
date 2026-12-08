import { describe, it, expect } from "vitest";
import { lunesDe, sumarDias } from "@/components/VentasSemana";

describe("semana de ventas", () => {
  it("el lunes de cualquier día (domingo es el último de la semana)", () => {
    expect(lunesDe("2026-12-08")).toBe("2026-12-07");   // martes
    expect(lunesDe("2026-12-07")).toBe("2026-12-07");   // lunes
    expect(lunesDe("2026-12-13")).toBe("2026-12-07");   // domingo
    expect(lunesDe("2027-01-01")).toBe("2026-12-28");
  });
  it("suma días cruzando mes y año", () => {
    expect(sumarDias("2026-12-28", 7)).toBe("2027-01-04");
    expect(sumarDias("2026-03-02", -7)).toBe("2026-02-23");
  });
});
