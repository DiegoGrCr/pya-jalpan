/**
 * Limpia lo que se escribe en un campo de importe o cantidad para que siempre sea un número válido:
 * quita «$», espacios, letras y las comas de miles («1,500» → «1500»; en es-MX el decimal es el punto)
 * y deja un solo punto decimal (con 0 delante si empieza con punto). Se aplica letra por letra mientras se escribe, por eso la coma no puede
 * interpretarse como decimal: al teclear «1,» todavía no se sabe si sigue «500» o «5».
 */
export function limpiarDecimal(v: string): string {
  let s = v.replace(/[^\d.]/g, "");
  if (s.startsWith(".")) s = "0" + s; // «.5» → «0.5»: un punto solo no es número
  const i = s.indexOf(".");
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "");
}
