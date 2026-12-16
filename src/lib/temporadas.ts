/**
 * Decoración de temporada para la remisión y la cotización impresas (PDF tamaño carta).
 * Con figuras vectoriales propias (sin imágenes), discretas:
 *  - un adorno sobre el logotipo del encabezado (gorro navideño, corona de cempasúchil, sombrero de charro…),
 *  - la línea de colores bajo el encabezado cambia por una de la temporada (foquitos, corazones, papel picado…) y
 *  - un saludo en el pie.
 * Se activa sola según la fecha y se puede desactivar en Configuración › Empresa.
 */
type Doc = import("jspdf").jsPDF;
type RGB = [number, number, number];
type P = [number, number];
/** Rectángulo donde quedó dibujado el logotipo del encabezado (mm) */
export interface Caja { x: number; y: number; w: number; h: number }

export type Temporada = "navidad" | "amor" | "madres" | "patrias" | "muertos";

/** Fechas (MM-DD, hora del centro de México); Navidad cruza el año nuevo */
export const TEMPORADAS: Record<Temporada, { nombre: string; desde: string; hasta: string; saludo: string; color: RGB }> = {
  navidad: { nombre: "Navidad y Año Nuevo", desde: "12-01", hasta: "01-06", saludo: "¡Felices fiestas y próspero año nuevo!", color: [178, 34, 34] },
  amor:    { nombre: "Día del Amor y la Amistad", desde: "02-07", hasta: "02-14", saludo: "¡Feliz día del amor y la amistad!", color: [214, 51, 108] },
  madres:  { nombre: "Día de las Madres", desde: "05-01", hasta: "05-10", saludo: "¡Feliz día a todas las mamás!", color: [190, 70, 140] },
  patrias: { nombre: "Fiestas Patrias", desde: "09-01", hasta: "09-16", saludo: "¡Viva México!", color: [0, 104, 71] },
  muertos: { nombre: "Día de Muertos", desde: "10-25", hasta: "11-02", saludo: "Celebrando nuestras tradiciones · Día de Muertos", color: [214, 110, 0] },
};

/** Temporada vigente en una fecha (o null) */
export function temporadaDe(fecha: Date = new Date()): Temporada | null {
  const md = fecha.toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }).slice(5);
  for (const [t, d] of Object.entries(TEMPORADAS) as [Temporada, (typeof TEMPORADAS)[Temporada]][]) {
    const dentro = d.desde <= d.hasta ? md >= d.desde && md <= d.hasta : md >= d.desde || md <= d.hasta;
    if (dentro) return t;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Geometría: figuras en coordenadas propias (mm, «y» hacia abajo) que se escalan, giran y colocan
// ---------------------------------------------------------------------------
const relleno = (doc: Doc, c: RGB) => doc.setFillColor(c[0], c[1], c[2]);
const trazo = (doc: Doc, c: RGB, grosor = 0.2) => doc.setDrawColor(c[0], c[1], c[2]).setLineWidth(grosor);

/** Polígono cerrado por puntos absolutos */
function figura(doc: Doc, pts: P[], estilo: "F" | "FD" = "F") {
  const rel = pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]);
  doc.lines(rel, pts[0][0], pts[0][1], [1, 1], estilo, true);
}
/** Curva cuadrática de a a b con control c (sin repetir el punto inicial si se encadena) */
const curva = (a: P, c: P, b: P, n = 12, conInicio = true): P[] =>
  Array.from({ length: n + 1 }, (_, i): P => {
    const t = i / n, u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
  }).slice(conInicio ? 0 : 1);
const ovalo = (cx: number, cy: number, rx: number, ry: number, n = 32): P[] =>
  Array.from({ length: n }, (_, i): P => [cx + rx * Math.cos((i / n) * 2 * Math.PI), cy + ry * Math.sin((i / n) * 2 * Math.PI)]);
/** Arco de circunferencia de a0 a a1 (grados) */
const arco = (cx: number, cy: number, r: number, a0: number, a1: number, n = 10): P[] =>
  Array.from({ length: n + 1 }, (_, i): P => { const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
/** Escala s, giro (grados, a favor del reloj) y posición o */
const colocar = (pts: P[], o: P, s: number, grados: number): P[] => {
  const a = (grados * Math.PI) / 180, c = Math.cos(a), si = Math.sin(a);
  return pts.map(([x, y]): P => [o[0] + s * (x * c - y * si), o[1] + s * (x * si + y * c)]);
};

// ---------------------------------------------------------------------------
// Figuras sueltas
// ---------------------------------------------------------------------------
function corazon(doc: Doc, x: number, y: number, s: number, c: RGB) {
  relleno(doc, c);
  doc.circle(x - s * 0.5, y, s * 0.56, "F").circle(x + s * 0.5, y, s * 0.56, "F");
  doc.triangle(x - s * 1.04, y + s * 0.18, x + s * 1.04, y + s * 0.18, x, y + s * 1.5, "F");
}

function flor(doc: Doc, x: number, y: number, r: number, c: RGB, centro: RGB = [250, 200, 60]) {
  relleno(doc, c);
  for (let k = 0; k < 5; k++) { const a = (k * 2 * Math.PI) / 5 - Math.PI / 2; doc.circle(x + Math.cos(a) * r, y + Math.sin(a) * r, r * 0.85, "F"); }
  relleno(doc, centro); doc.circle(x, y, r * 0.65, "F");
}

function hoja(doc: Doc, x: number, y: number, largo: number, grados: number, c: RGB = [70, 145, 70]) {
  relleno(doc, c);
  figura(doc, colocar([...curva([0, 0], [largo / 2, -largo * 0.42], [largo, 0]), ...curva([largo, 0], [largo / 2, largo * 0.42], [0, 0], 12, false)], [x, y], 1, grados));
}

/** Cempasúchil: bola de pétalos rizados naranja con centro amarillo */
function cempasuchil(doc: Doc, x: number, y: number, r: number) {
  relleno(doc, [214, 96, 0]);
  for (let k = 0; k < 11; k++) { const a = (k * 2 * Math.PI) / 11; doc.circle(x + Math.cos(a) * r * 0.66, y + Math.sin(a) * r * 0.66, r * 0.42, "F"); }
  relleno(doc, [240, 140, 10]);
  for (let k = 0; k < 8; k++) { const a = (k * 2 * Math.PI) / 8 + 0.3; doc.circle(x + Math.cos(a) * r * 0.36, y + Math.sin(a) * r * 0.36, r * 0.36, "F"); }
  relleno(doc, [255, 190, 40]); doc.circle(x, y, r * 0.3, "F");
}

function copo(doc: Doc, x: number, y: number, r: number, c: RGB = [150, 185, 215]) {
  trazo(doc, c, 0.22);
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3, ca = Math.cos(a), sa = Math.sin(a);
    doc.line(x, y, x + r * ca, y + r * sa);
    const px = x + r * 0.58 * ca, py = y + r * 0.58 * sa;
    for (const d of [-0.75, 0.75]) doc.line(px, py, px + r * 0.34 * Math.cos(a + d), py + r * 0.34 * Math.sin(a + d));
  }
}

// ---------------------------------------------------------------------------
// Adornos sobre el logotipo
// ---------------------------------------------------------------------------
const BLANCO: RGB = [255, 255, 255];

/** Gorro navideño ladeado a la izquierda, con la punta caída hacia la orilla de la hoja */
function gorro(doc: Doc, o: P, s: number, grados: number) {
  const pon = (pts: P[]) => colocar(pts, o, s, grados);
  // cuerpo rojo
  const cuerpo: P[] = [
    ...curva([5.6, 0], [4.8, -8], [-0.6, -8.9]),
    ...curva([-0.6, -8.9], [-6.4, -9.4], [-8.6, -3.2], 12, false),
    ...curva([-8.6, -3.2], [-5.8, -6.3], [-2.8, -5.6], 12, false),
    ...curva([-2.8, -5.6], [-4.9, -3], [-5.6, 0], 12, false),
  ];
  relleno(doc, [200, 28, 42]); figura(doc, pon(cuerpo));
  // sombra del doblez
  relleno(doc, [150, 18, 32]);
  figura(doc, pon([...curva([-8.6, -3.2], [-5.8, -6.3], [-2.8, -5.6]), ...curva([-2.8, -5.6], [-5.6, -5.0], [-8.6, -3.2], 12, false)]));
  // brillo del lado derecho
  relleno(doc, [228, 70, 80]);
  figura(doc, pon([...curva([3.8, -0.6], [3.4, -6.2], [-0.4, -7.7]), ...curva([-0.4, -7.7], [2.2, -5.6], [2.6, -0.6], 12, false)]));
  // borde de peluche y pompón
  trazo(doc, [205, 205, 205], 0.25); relleno(doc, BLANCO);
  figura(doc, pon([...arco(-5.4, 0, 1.55, 90, 270), ...arco(5.4, 0, 1.55, -90, 90)]), "FD");
  figura(doc, pon(ovalo(-8.6, -3.2, 1.65, 1.65, 24)), "FD");
}

/** Sombrero de charro: copa alta con listón tricolor y ala con las puntas hacia arriba */
function sombrero(doc: Doc, o: P, s: number, grados: number) {
  const pon = (pts: P[]) => colocar(pts, o, s, grados);
  const cafe: RGB = [110, 70, 35], fieltro: RGB = [212, 168, 104], oro: RGB = [205, 160, 40];
  trazo(doc, cafe, 0.3); relleno(doc, fieltro);
  figura(doc, pon([...curva([-3.9, 0.4], [-4.6, -7], [0, -8]), ...curva([0, -8], [4.6, -7], [3.9, 0.4], 12, false)]), "FD");
  // listón verde, blanco y rojo en la base de la copa
  const franja = (x0: number, x1: number, c: RGB) => { relleno(doc, c); figura(doc, pon([[x0 - 0.12, -0.6], [x0, -2.6], [x1, -2.6], [x1 + 0.12, -0.6]])); };
  franja(-4.05, -1.35, [0, 104, 71]); franja(-1.35, 1.35, BLANCO); franja(1.35, 4.05, [206, 17, 38]);
  // ala
  trazo(doc, cafe, 0.3); relleno(doc, fieltro);
  const ala: P[] = [...curva([-10, -2.2], [0, 1.6], [10, -2.2]), ...curva([10, -2.2], [0, 5.4], [-10, -2.2], 12, false)];
  figura(doc, pon(ala), "FD");
  // bordado dorado en el ala
  relleno(doc, oro);
  for (const p of curva([-8, -0.6], [0, 3.6], [8, -0.6], 8)) figura(doc, pon(ovalo(p[0], p[1], 0.32, 0.32, 10)));
}

/** Corona sobre la parte de arriba del logotipo: flores repartidas en un arco */
function corona(doc: Doc, cx: number, cy: number, r: number, dibujar: (x: number, y: number, k: number) => void, hojas: RGB) {
  const n = 7;
  const pos = Array.from({ length: n }, (_, k): P => { const a = ((-158 + (136 * k) / (n - 1)) * Math.PI) / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  // hojas entre flor y flor, apuntando hacia afuera
  for (let k = 0; k < n - 1; k++) {
    const [x, y] = [(pos[k][0] + pos[k + 1][0]) / 2, (pos[k][1] + pos[k + 1][1]) / 2];
    const ang = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
    hoja(doc, x, y, r * 0.26, ang - 25, hojas); hoja(doc, x, y, r * 0.22, ang + 30, hojas);
  }
  pos.forEach(([x, y], k) => dibujar(x, y, k));
}

/** Adorno de la temporada sobre el logotipo del encabezado */
function adornoLogo(doc: Doc, t: Temporada, b: Caja) {
  const r = Math.min(b.w, b.h) / 2, cx = b.x + b.w / 2, cy = b.y + b.h / 2, s = r / 7.65;
  if (t === "navidad") {
    gorro(doc, [cx - 0.12 * r, cy - 0.74 * r], s * 0.88, -12);
  } else if (t === "patrias") {
    sombrero(doc, [cx, cy - 0.66 * r], s * 0.8, -7);
  } else if (t === "muertos") {
    const magenta: RGB = [190, 25, 110];
    corona(doc, cx, cy, r * 0.98, (x, y, k) => {
      if (k % 2) { flor(doc, x, y, r * 0.11, magenta, [120, 10, 70]); } else cempasuchil(doc, x, y, r * (k === 3 ? 0.27 : 0.23));
    }, [60, 120, 50]);
  } else if (t === "madres") {
    const tonos: RGB[] = [[236, 120, 170], [250, 200, 218], [186, 120, 210], [245, 150, 120]];
    corona(doc, cx, cy, r * 0.98, (x, y, k) => flor(doc, x, y, r * (k === 3 ? 0.165 : 0.135), tonos[k % tonos.length]), [80, 160, 80]);
  } else if (t === "amor") {
    // corazones que salen flotando del logotipo
    const arriba: [number, number, number, RGB][] = [
      [cx + r * 0.62, cy - r * 0.72, 1.55, [214, 40, 80]],
      [cx + r * 1.12, cy - r * 1.18, 1.05, [240, 110, 150]],
      [cx + r * 1.42, cy - r * 1.62, 0.75, [190, 20, 60]],
    ];
    for (const [x, y, k, c] of arriba) { corazon(doc, x, y, k * s * 1.2, BLANCO); corazon(doc, x, y + 0.1 * s, k * s, c); }
  }
}

// ---------------------------------------------------------------------------
// Línea de temporada: va en lugar de la línea de colores del encabezado (de x0 a x1; y = su orilla de arriba).
// Mide a lo más ~3 mm de alto para no tocar el encabezado ni los datos del cliente.
// ---------------------------------------------------------------------------
/** Reparte n posiciones entre x0 y x1 con separación cercana a «paso» */
const repartir = (x0: number, x1: number, paso: number): number[] => {
  const n = Math.max(2, Math.floor((x1 - x0) / paso) + 1), d = (x1 - x0) / (n - 1);
  return Array.from({ length: n }, (_, i) => x0 + i * d);
};

export function lineaTemporada(doc: Doc, t: Temporada, x0: number, x1: number, y: number) {
  doc.saveGraphicsState();
  const yc = y + 0.55;   // centro de la línea de colores original (1.1 mm)
  if (t === "navidad") {
    // serie de foquitos: cable verde con focos de colores
    trazo(doc, [30, 90, 50], 0.35);
    const xs = repartir(x0 + 1.5, x1 - 1.5, 6.5);
    for (let i = 0; i < xs.length - 1; i++) {   // el cable cuelga un poco entre foco y foco
      const pts = curva([xs[i], yc], [(xs[i] + xs[i + 1]) / 2, yc + 1], [xs[i + 1], yc], 6);
      for (let k = 1; k < pts.length; k++) doc.line(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]);
    }
    const colores: RGB[] = [[210, 35, 45], [230, 170, 30], [35, 140, 75], [40, 100, 190]];
    xs.forEach((x, i) => {
      const g = i % 2 ? 14 : -14;   // focos un poco ladeados, alternando
      relleno(doc, [120, 120, 120]); figura(doc, colocar([[-0.42, 0], [0.42, 0], [0.42, 0.7], [-0.42, 0.7]], [x, yc], 1, g));
      relleno(doc, colores[i % colores.length]); figura(doc, colocar(ovalo(0, 1.75, 0.68, 1.1, 18), [x, yc], 1, g));
      relleno(doc, BLANCO); figura(doc, colocar(ovalo(-0.22, 1.45, 0.16, 0.3, 10), [x, yc], 1, g));
    });
  } else if (t === "amor") {
    trazo(doc, [240, 150, 180], 0.4); doc.line(x0, yc, x1, yc);
    const tonos: RGB[] = [[214, 40, 80], [240, 110, 150]];
    repartir(x0 + 2, x1 - 2, 9).forEach((x, i) => { corazon(doc, x, yc - 0.5, 1.15, BLANCO); corazon(doc, x, yc - 0.45, 0.85, tonos[i % 2]); });
  } else if (t === "madres") {
    // enredadera con florecitas y hojas
    const yv = (x: number) => yc + 0.45 * Math.sin((x - x0) / 3.2);
    trazo(doc, [80, 150, 80], 0.35);
    for (let x = x0; x < x1; x += 0.8) doc.line(x, yv(x), Math.min(x + 0.8, x1), yv(Math.min(x + 0.8, x1)));
    const tonos: RGB[] = [[236, 120, 170], [186, 120, 210], [245, 150, 120]];
    repartir(x0 + 3, x1 - 3, 11).forEach((x, i) => {
      hoja(doc, x + 0.9, yv(x) + 0.1, 1.7, 25, [90, 165, 90]); hoja(doc, x - 0.9, yv(x) - 0.1, 1.7, 205, [90, 165, 90]);
      flor(doc, x, yv(x), 0.62, tonos[i % tonos.length]);
    });
  } else if (t === "patrias") {
    // banderines chiquitos verde, blanco y rojo colgando de un cordón
    trazo(doc, [130, 130, 130], 0.2); doc.line(x0, y + 0.3, x1, y + 0.3);
    const colores: RGB[] = [[0, 104, 71], BLANCO, [206, 17, 38]];
    const ancho = 2.8, sep = 0.5, n = Math.floor((x1 - x0 + sep) / (ancho + sep)), ini = x0 + (x1 - x0 - (n * ancho + (n - 1) * sep)) / 2;
    for (let k = 0; k < n; k++) {
      const x = ini + k * (ancho + sep), c = colores[k % 3];
      relleno(doc, c); doc.triangle(x, y + 0.3, x + ancho, y + 0.3, x + ancho / 2, y + 2.7, "F");
      if (c === BLANCO) { trazo(doc, [175, 175, 175], 0.15); doc.triangle(x, y + 0.3, x + ancho, y + 0.3, x + ancho / 2, y + 2.7, "S"); }
    }
  } else if (t === "muertos") {
    // papel picado chiquito: banderitas con orilla en picos y calados blancos
    trazo(doc, [140, 140, 140], 0.2); doc.line(x0, y, x1, y);
    const colores: RGB[] = [[228, 0, 124], [255, 140, 0], [123, 44, 191], [0, 160, 80], [255, 190, 0], [0, 140, 210]];
    const ancho = 5.6, sep = 0.7, alto = 1.9, diente = 0.6;
    const n = Math.floor((x1 - x0 + sep) / (ancho + sep)), ini = x0 + (x1 - x0 - (n * ancho + (n - 1) * sep)) / 2;
    for (let k = 0; k < n; k++) {
      const x = ini + k * (ancho + sep);
      relleno(doc, colores[k % colores.length]); doc.rect(x, y, ancho, alto, "F");
      for (let i = 0; i < 4; i++) doc.triangle(x + (i * ancho) / 4, y + alto, x + ((i + 1) * ancho) / 4, y + alto, x + ((i + 0.5) * ancho) / 4, y + alto + diente, "F");
      relleno(doc, BLANCO);
      doc.circle(x + ancho / 2, y + alto / 2, 0.38, "F");
      for (const dx of [-1.6, 1.6]) doc.circle(x + ancho / 2 + dx, y + alto / 2, 0.22, "F");
    }
  }
  doc.restoreGraphicsState();
  doc.setLineWidth(0.2).setDrawColor(0);
}

/** Iconito a los lados del saludo (centrado en x, y) */
function icono(doc: Doc, t: Temporada, x: number, y: number) {
  if (t === "navidad") copo(doc, x, y, 1.15, TEMPORADAS.navidad.color);
  else if (t === "amor") corazon(doc, x, y - 0.45, 0.8, TEMPORADAS.amor.color);
  else if (t === "madres") flor(doc, x, y, 0.62, [236, 120, 170]);
  else if (t === "muertos") cempasuchil(doc, x, y, 1.15);
  else if (t === "patrias") {
    ([[0, 104, 71], BLANCO, [206, 17, 38]] as RGB[]).forEach((c, i) => { relleno(doc, c); doc.rect(x - 1.5 + i, y - 1, 1, 2, "F"); });
    trazo(doc, [170, 170, 170], 0.15); doc.rect(x - 1.5, y - 1, 3, 2, "S");
  }
}

export interface OpcionesDecorado {
  /** Ancho y alto de la hoja (mm) */
  W: number; H: number;
  /** Logotipo del encabezado en esta página (solo la primera) */
  logo?: Caja | null;
  /** Saludo de la temporada en el pie */
  saludo: boolean;
  ySaludo?: number;
}

/** Decora la página actual: adorno en el logotipo y, si se pide, el saludo en el pie (la línea de temporada va aparte) */
export function decorarPagina(doc: Doc, t: Temporada, o: OpcionesDecorado) {
  doc.saveGraphicsState();
  if (o.logo) adornoLogo(doc, t, o.logo);
  if (o.saludo) {
    const c = TEMPORADAS[t].color, y = o.ySaludo ?? o.H - 5.2;
    doc.setFont("helvetica", "bolditalic").setFontSize(8).setTextColor(c[0], c[1], c[2]).text(TEMPORADAS[t].saludo, o.W / 2, y, { align: "center" });
    const medio = doc.getTextWidth(TEMPORADAS[t].saludo) / 2 + 3.2;
    icono(doc, t, o.W / 2 - medio, y - 1); icono(doc, t, o.W / 2 + medio, y - 1);
    doc.setFont("helvetica", "normal");
  }
  doc.restoreGraphicsState();
  doc.setLineWidth(0.2).setDrawColor(0);
}
