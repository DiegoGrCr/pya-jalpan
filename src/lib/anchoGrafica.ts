import { useEffect, useState } from "react";

/** Ancho del dibujo de las gráficas: más angosto en celular para que las letras no se encojan. */
export function useAnchoGrafica() {
  const [ancho, setAncho] = useState(720);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 639px)");
    const medir = () => setAncho(m.matches ? 360 : 720);
    medir();
    m.addEventListener("change", medir);
    return () => m.removeEventListener("change", medir);
  }, []);
  return ancho;
}
