/**
 * Preguntas al usuario con ventana propia del sistema (en lugar de las del navegador).
 * La ventana la pinta <Dialogos /> en Shell; aquí solo se pide y se espera la respuesta.
 */
export interface Pregunta {
  tipo: "confirmar" | "texto";
  /** Primera línea en grande; lo que sigue tras un salto de línea va como explicación */
  mensaje: string;
  aceptar?: string;
  cancelar?: string;
  /** Botón rojo: borra, cancela o no se puede deshacer */
  peligro?: boolean;
  valor?: string;
  etiqueta?: string;
  /** No deja aceptar sin escribir algo */
  requerido?: boolean;
  minimo?: number;
  campo?: "texto" | "numero" | "contrasena";
}
type Mostrar = (p: Pregunta) => Promise<string | null>;
let mostrar: Mostrar | null = null;
export const conectarDialogos = (m: Mostrar | null) => { mostrar = m; };

const pedir = async (p: Pregunta) => {
  if (!mostrar) throw new Error("La ventana de preguntas no está lista. Recarga la página.");
  return mostrar(p);
};

/** true si aceptó */
export const confirmar = async (mensaje: string, o: Omit<Pregunta, "tipo" | "mensaje"> = {}) =>
  (await pedir({ ...o, tipo: "confirmar", mensaje })) !== null;

/** Lo que escribió (sin espacios a los lados), o null si canceló */
export const pedirTexto = (mensaje: string, o: Omit<Pregunta, "tipo" | "mensaje"> = {}) =>
  pedir({ ...o, tipo: "texto", mensaje });
