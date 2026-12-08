/**
 * Imágenes que se guardan en la base como data URL (logos de sucursal, foto de perfil):
 * se reducen en el navegador para que pesen poco.
 */
export async function imagenComoDataUrl(archivo: File, maxAncho: number, maxAlto: number, limite: number, fondoBlanco = true): Promise<string> {
  if (!archivo.type.startsWith("image/")) throw new Error("El archivo no es una imagen.");
  const url = URL.createObjectURL(archivo);
  try {
    const img = await new Promise<HTMLImageElement>((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error("No se pudo leer la imagen.")); i.src = url; });
    const k = Math.min(1, maxAncho / img.width, maxAlto / img.height);
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const ctx = c.getContext("2d")!;
    if (fondoBlanco) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const png = c.toDataURL("image/png");
    if (png.length <= limite) return png;
    const jpg = c.toDataURL("image/jpeg", 0.85);
    if (jpg.length <= limite) return jpg;
    return c.toDataURL("image/jpeg", 0.6);
  } finally { URL.revokeObjectURL(url); }
}

/** Foto de perfil: cuadrada, 320 px. La imagen entra completa (sin recortar) sobre fondo blanco,
 *  porque muchos ponen ahí su logo y también sale en el recibo de retiro. */
export async function fotoPerfil(archivo: File): Promise<string> {
  if (!archivo.type.startsWith("image/")) throw new Error("El archivo no es una imagen.");
  const url = URL.createObjectURL(archivo);
  try {
    const img = await new Promise<HTMLImageElement>((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => mal(new Error("No se pudo leer la imagen.")); i.src = url; });
    const T = 320, k = Math.min(T / img.width, T / img.height);
    const w = Math.round(img.width * k), h = Math.round(img.height * k);
    const c = document.createElement("canvas"); c.width = T; c.height = T;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, T, T);
    ctx.drawImage(img, (T - w) / 2, (T - h) / 2, w, h);
    return c.toDataURL("image/jpeg", 0.85);
  } finally { URL.revokeObjectURL(url); }
}
