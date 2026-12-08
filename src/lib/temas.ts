/**
 * Colores de interfaz por usuario. "verde" (o vacío) es el normal del sistema (globals.css);
 * los demás reemplazan las variables CSS al iniciar sesión.
 */
export const TEMAS: Record<string, { nombre: string; vars: Record<string, string> }> = {
  verde: { nombre: "Verde azulado (normal)", vars: {} },
  morado: { nombre: "Morado", vars: {
    "--fondo": "#f3f1f8", "--borde": "#ddd6ea", "--resalte": "#f1eafe", "--acento": "#6d28d9",
    "--menu": "#251c42", "--menu-texto": "#e4dcf7", "--menu-activo": "#34285a", "--barra": "#1e1736" } },
  terracota: { nombre: "Terracota", vars: {
    "--fondo": "#f6f1ee", "--borde": "#e2d6cf", "--resalte": "#fbeee6", "--acento": "#b4532a",
    "--menu": "#33211a", "--menu-texto": "#f0e2da", "--menu-activo": "#4a3026", "--barra": "#2a1a14" } },
  grafito: { nombre: "Grafito y ámbar", vars: {
    "--fondo": "#f1f2f4", "--borde": "#d9dce1", "--resalte": "#fdf3e3", "--acento": "#b45309",
    "--menu": "#23272e", "--menu-texto": "#e2e5ea", "--menu-activo": "#323844", "--barra": "#1c1f24" } },
};

/** Colores guardados en el equipo para pintarlos antes de que cargue la página (sin parpadeo verde). */
export const CLAVE_TEMA = "tema-colores";

/** Aplica el tema al documento (o lo quita si es el normal) y lo recuerda en el equipo. */
export function aplicarTema(tema: string | null | undefined) {
  const raiz = document.documentElement;
  for (const t of Object.values(TEMAS)) for (const k of Object.keys(t.vars)) raiz.style.removeProperty(k);
  const vars = TEMAS[tema ?? ""]?.vars ?? {};
  for (const [k, v] of Object.entries(vars)) raiz.style.setProperty(k, v);
  try {
    if (Object.keys(vars).length) localStorage.setItem(CLAVE_TEMA, JSON.stringify(vars));
    else localStorage.removeItem(CLAVE_TEMA);
  } catch { /* sin almacenamiento local: solo no se recuerda */ }
}

/** Script que va en el <head>: aplica los colores guardados antes de pintar. */
export const SCRIPT_TEMA = `try{var t=JSON.parse(localStorage.getItem("${CLAVE_TEMA}")||"{}");for(var k in t)if(/^--[a-z-]+$/.test(k))document.documentElement.style.setProperty(k,String(t[k]))}catch(e){}`;
