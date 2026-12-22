/**
 * Logo de la empresa dentro del sistema: es la imagen original, pero su fondo negro toma el color del tema
 * (mezcla «screen»: lo negro deja ver el fondo y los colores del logo se conservan).
 */
export default function LogoSistema({ tam }: { tam: number }) {
  return (
    <span className="inline-block shrink-0 rounded-full overflow-hidden isolate" style={{ width: tam, height: tam, background: "color-mix(in srgb, var(--acento) 36%, black)" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-sistema.png" alt="" width={tam} height={tam} className="block mix-blend-screen" />
    </span>
  );
}
