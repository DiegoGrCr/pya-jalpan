/**
 * Condiciones generales de la remisión por secciones, y utilidades de texto del formato carta.
 * Formato del texto (Configuración › Empresa): una línea corta sin punto final es un título; cada línea
 * siguiente es un párrafo; una línea vacía separa secciones. Las viñetas («·», «•», «-», «*») se quitan
 * (en la hoja cada párrafo va separado) y un renglón cortado a la mitad (empieza en minúscula o el anterior
 * no terminó) se une al párrafo anterior, para que se pueda pegar el texto tal cual de Word o de un PDF.
 * El texto anterior (un solo bloque con párrafos que empiezan con «-») también se acomoda.
 */
export interface Seccion { titulo: string | null; parrafos: string[] }

/** La frase de conformidad va junto a la firma del cliente; no se repite en las condiciones. */
const RECIBI = /^recib[ií]\s+(el\s+)?material\s+amparado/i;

/** Viñeta al inicio del renglón */
const VINETA = /^[-·•*–]\s*/;
/** Viñetas dentro del mismo renglón (texto anterior: «… -Otra regla …») */
const VINETA_DENTRO = /(?:^|\s)[-·•]\s*(?=[A-ZÁÉÍÓÚÑ¿])/;
/** Termina en abreviatura con punto («Precios e I.V.A.», «M.N.»): no es punto final */
const ABREVIATURA = /(?:^|[\s.])[A-Za-zÁÉÍÓÚÑ]\.$/;
const esTitulo = (l: string) => l.length <= 45 && !VINETA.test(l) && !RECIBI.test(l) && (!/[.,;]$/.test(l) || ABREVIATURA.test(l));

export function seccionesCondiciones(texto: string | null | undefined): Seccion[] {
  const out: Seccion[] = [];
  let actual: Seccion | null = null;
  for (const cruda of (texto ?? "").replace(/\r/g, "").split("\n")) {
    const l = cruda.replace(/[\u00a0\t]/g, " ").replace(/\s+/g, " ").trim();
    if (!l) { actual = null; continue; }
    const vineta = VINETA.test(l);
    const ps = actual?.parrafos ?? [];
    // renglón cortado a la mitad: sigue el párrafo anterior
    if (ps.length && !vineta && (/^[a-záéíóúñü(]/.test(l) || !/[.!?:;)]$/.test(ps[ps.length - 1]))) {
      ps[ps.length - 1] += ` ${l}`;
      continue;
    }
    // después de un título viene al menos un párrafo (aunque el renglón sea corto, p. ej. cortado a la mitad)
    const trasTitulo = !!actual?.titulo && !ps.length;
    if (!trasTitulo && esTitulo(l)) { actual = { titulo: l.replace(/:\s*$/, ""), parrafos: [] }; out.push(actual); continue; }
    if (!actual) { actual = { titulo: null, parrafos: [] }; out.push(actual); }
    for (const p of l.split(VINETA_DENTRO)) {
      const t = p.replace(VINETA, "").trim();
      if (t) actual.parrafos.push(t);
    }
  }
  return out
    .map((s) => ({ ...s, parrafos: s.parrafos.filter((p) => !RECIBI.test(p)) }))
    .filter((s) => s.parrafos.length || s.titulo);
}

/**
 * Reparte bloques (en orden) en `n` columnas seguidas, buscando que la más alta sea lo más baja posible.
 * Devuelve los índices de inicio de cada columna.
 */
export function repartirColumnas(alturas: number[], n = 3): number[][] {
  const k = alturas.length;
  if (!k) return [];
  const pref = [0]; for (const a of alturas) pref.push(pref[pref.length - 1] + a);
  const suma = (i: number, j: number) => pref[j] - pref[i];
  // mejor[c][i]: altura máxima mínima repartiendo bloques i..k en c columnas
  const cols = Math.min(n, k);
  const mejor: number[][] = Array.from({ length: cols + 1 }, () => Array(k + 1).fill(Infinity));
  const corte: number[][] = Array.from({ length: cols + 1 }, () => Array(k + 1).fill(k));
  for (let i = 0; i <= k; i++) mejor[1][i] = suma(i, k);
  for (let c = 2; c <= cols; c++) {
    for (let i = 0; i <= k; i++) {
      for (let j = i + 1; j <= k; j++) {
        const v = Math.max(suma(i, j), mejor[c - 1][j]);
        if (v < mejor[c][i]) { mejor[c][i] = v; corte[c][i] = j; }
      }
    }
  }
  const grupos: number[][] = [];
  let i = 0;
  for (let c = cols; c >= 1 && i < k; c--) {
    const j = c === 1 ? k : corte[c][i];
    grupos.push(Array.from({ length: j - i }, (_, x) => i + x));
    i = j;
  }
  return grupos.filter((g) => g.length);
}

/** «POPEN ISAI DELGADILLO GONZALEZ» → «Popen Isai Delgadillo Gonzalez». Solo si viene todo en mayúsculas. */
const SIGLAS = new Set(["SA", "CV", "RL", "SC", "AC", "SAPI", "SAS", "SPR", "S.A.", "C.V.", "R.L.", "S.C.", "A.C.", "RFC"]);
const ENLACES = new Set(["de", "del", "la", "las", "los", "y", "e"]);
export function nombrePropio(s: string | null | undefined): string {
  const t = (s ?? "").trim();
  if (!t || /[a-záéíóúñ]/.test(t)) return t;
  return t.split(/(\s+)/).map((w, i) => {
    if (/^\s+$/.test(w) || !w) return w;
    if (SIGLAS.has(w.replace(/,$/, ""))) return w;
    const l = w.toLowerCase();
    if (i > 0 && ENLACES.has(l)) return l;
    return l.charAt(0).toUpperCase() + l.slice(1);
  }).join("");
}

/** Teléfono de 10 dígitos como «441 296 1503»; si no, tal cual. */
export const telefonoBonito = (t: string | null | undefined) => {
  const d = (t ?? "").replace(/\D/g, "");
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : (t ?? "").trim();
};

/** Unidad como se lee: «M2» → «m²», «PIEZA» → «Pieza», «KG» → «kg». */
export function unidadBonita(u: string): string {
  const l = u.trim().toLowerCase();
  const fijas: Record<string, string> = { m2: "m²", "m²": "m²", m3: "m³", ml: "ml", m: "m", kg: "kg", g: "g", l: "L", lt: "L", lts: "L", pza: "Pza", pzas: "Pzas" };
  return fijas[l] ?? (l ? l.charAt(0).toUpperCase() + l.slice(1) : u);
}
