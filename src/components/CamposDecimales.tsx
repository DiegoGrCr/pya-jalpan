"use client";
import { useEffect } from "react";
import { limpiarDecimal } from "@/lib/numeros";

/**
 * Todos los campos numéricos (inputMode="decimal") aceptan lo que se escriba con comas, «$» o espacios
 * y lo dejan como número válido antes de que la pantalla lo lea (p. ej. «1,500» → «1500»), así ningún
 * importe con coma rompe la captura. Se corrige el valor en la fase de captura del evento, antes que React.
 */
const fijarValor = typeof window !== "undefined" ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set : undefined;

export default function CamposDecimales() {
  useEffect(() => {
    const alEscribir = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement) || el.inputMode !== "decimal") return;
      const limpio = limpiarDecimal(el.value);
      // El setter nativo evita que React crea que el valor ya estaba así y no avise del cambio.
      if (limpio !== el.value) fijarValor?.call(el, limpio);
    };
    document.addEventListener("input", alEscribir, true);
    return () => document.removeEventListener("input", alEscribir, true);
  }, []);
  return null;
}
