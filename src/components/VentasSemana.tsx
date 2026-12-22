"use client";
/**
 * Ventas de la semana por día (lunes a sábado; el domingo solo si hubo ventas), con la semana anterior
 * en barra clara al lado para comparar. Flechas para ir a semanas pasadas. Hora del centro de México.
 */
import { useEffect, useMemo, useState } from "react";
import { useAnchoGrafica } from "@/lib/anchoGrafica";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { fmtImporte } from "@/lib/unidades";

const $ = (n: number) => `$${fmtImporte(n)}`;
const DIAS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "YYYY-MM-DD" de hoy en hora del centro */
const hoyMx = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
/** Suma días a una fecha "YYYY-MM-DD" (aritmética en UTC, sin horario de verano) */
export function sumarDias(f: string, n: number) {
  const d = new Date(`${f}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Lunes de la semana de esa fecha */
export function lunesDe(f: string) {
  const dia = new Date(`${f}T12:00:00Z`).getUTCDay();   // 0 = domingo
  return sumarDias(f, dia === 0 ? -6 : 1 - dia);
}
const corta = (f: string) => `${Number(f.slice(8))} ${MESES[Number(f.slice(5, 7)) - 1]}`;

interface Dia { fecha: string; total: number; ventas: number }

/** Ventas confirmadas desde el lunes anterior hasta el domingo de la semana elegida, por día */
async function ventasPorDia(lunes: string, sucursal: string): Promise<Record<string, Dia>> {
  const desde = sumarDias(lunes, -7), hasta = sumarDias(lunes, 7);
  const r: Record<string, Dia> = {};
  for (let pag = 0; ; pag++) {
    let q = supabase().from("ventas").select("fecha, total").eq("estado", "confirmada")
      .gte("fecha", `${desde}T00:00:00-06:00`).lt("fecha", `${hasta}T00:00:00-06:00`)
      .order("fecha").range(pag * 1000, pag * 1000 + 999);
    if (sucursal) q = q.eq("sucursal_id", sucursal);
    const { data, error } = await q;
    if (error) throw error;
    for (const v of (data ?? []) as { fecha: string; total: string }[]) {
      const f = new Date(v.fecha).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
      const d = (r[f] ??= { fecha: f, total: 0, ventas: 0 });
      d.total += Number(v.total); d.ventas++;
    }
    if ((data ?? []).length < 1000) return r;
  }
}

const H = 250, M = { izq: 56, der: 12, arr: 12, aba: 40 };
const compacto = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : `${Math.round(n)}`;
function escala(max: number) {
  if (max <= 0) return { tope: 1, paso: 1 };
  const bruto = max / 4, p = 10 ** Math.floor(Math.log10(bruto)), r = bruto / p;
  const paso = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 5 ? 5 : 10) * p;
  return { tope: Math.ceil(max / paso) * paso, paso };
}

export default function VentasSemana({ sucursal }: { sucursal: string }) {
  const lunesHoy = lunesDe(hoyMx());
  const [lunes, setLunes] = useState(lunesHoy);
  const [datos, setDatos] = useState<Record<string, Dia> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = useAnchoGrafica();

  useEffect(() => {
    let vivo = true;
    setDatos(null); setMsg(null);
    ventasPorDia(lunes, sucursal).then((d) => { if (vivo) setDatos(d); }).catch((e) => { if (vivo) setMsg(mensajeError(e)); });
    return () => { vivo = false; };
  }, [lunes, sucursal]);

  const filas = useMemo(() => {
    const todos = DIAS.map((nombre, i) => {
      const f = sumarDias(lunes, i), a = sumarDias(lunes, i - 7);
      return { nombre, fecha: f, actual: datos?.[f] ?? { fecha: f, total: 0, ventas: 0 }, anterior: datos?.[a] ?? { fecha: a, total: 0, ventas: 0 } };
    });
    // domingo solo si alguna de las dos semanas vendió ese día
    return todos[6].actual.ventas || todos[6].anterior.ventas ? todos : todos.slice(0, 6);
  }, [datos, lunes]);

  const totalAct = filas.reduce((s, x) => s + x.actual.total, 0);
  const totalAnt = filas.reduce((s, x) => s + x.anterior.total, 0);
  const hoy = hoyMx();
  const esActual = lunes === lunesHoy;
  // La semana en curso se compara contra los mismos días de la anterior, no contra la semana completa
  const comparable = filas.filter((x) => x.fecha <= hoy).reduce((s, x) => s + x.anterior.total, 0);
  const cambio = comparable > 0 ? ((totalAct - comparable) / comparable) * 100 : null;
  const titulo = esActual ? "Esta semana" : lunes === sumarDias(lunesHoy, -7) ? "Semana pasada" : `Semana del ${corta(lunes)}`;

  const { tope, paso } = escala(Math.max(0, ...filas.flatMap((x) => [x.actual.total, x.anterior.total])));
  const ancho = W - M.izq - M.der, altoP = H - M.arr - M.aba, banda = ancho / filas.length;
  const barra = Math.max(6, Math.min(30, (banda - 14) / 2));
  const y = (v: number) => M.arr + altoP - (Math.max(v, 0) / tope) * altoP;
  const marcas = Array.from({ length: Math.round(tope / paso) + 1 }, (_, i) => i * paso);
  const forma = (x: number, top: number) => {
    const h = Math.max(0, M.arr + altoP - top), r = Math.min(4, barra / 2, h);
    return h > 0 ? `M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barra - r} Q${x + barra},${top} ${x + barra},${top + r} V${top + h} Z` : "";
  };

  return (
    <div>
      <div className="flex flex-wrap justify-between items-center gap-2 mb-1">
        <h2 className="text-lg">Ventas por día · {titulo} <span className="font-semibold">{$(totalAct)}</span>
          {cambio !== null && <span className={`ml-2 text-sm ${cambio >= 0 ? "text-emerald-700" : "text-[var(--peligro)]"}`}>{cambio >= 0 ? "▲" : "▼"} {Math.abs(cambio).toFixed(0)}% vs. {esActual ? "los mismos días de la semana anterior" : "semana anterior"}</span>}
        </h2>
        <div className="flex items-center gap-1 text-sm">
          <button className="px-2 py-1 rounded border border-[var(--borde)]" onClick={() => setLunes(sumarDias(lunes, -7))} aria-label="Semana anterior">◀</button>
          <span className="px-2 whitespace-nowrap">{corta(lunes)} – {corta(sumarDias(lunes, filas.length - 1))}</span>
          <button className="px-2 py-1 rounded border border-[var(--borde)] disabled:opacity-30" disabled={esActual} onClick={() => setLunes(sumarDias(lunes, 7))} aria-label="Semana siguiente">▶</button>
          {!esActual && <button className="underline ml-1" onClick={() => setLunes(lunesHoy)}>Hoy</button>}
        </div>
      </div>
      {msg && <div className="text-sm text-[var(--peligro)]">{msg}</div>}
      <div className="relative w-full" role="img"
        aria-label={`Ventas por día: ${filas.map((x) => `${x.nombre} ${$(x.actual.total)} (semana anterior ${$(x.anterior.total)})`).join(", ")}`}>
        <svg viewBox={`0 0 ${W} ${H}`} className={`w-full h-auto ${datos ? "" : "opacity-40"}`} onMouseLeave={() => setHover(null)}>
          {marcas.map((m) => (
            <g key={m}>
              <line x1={M.izq} x2={W - M.der} y1={y(m)} y2={y(m)} stroke="var(--borde)" strokeWidth={m === 0 ? 1.5 : 1} />
              <text x={M.izq - 8} y={y(m) + 4} textAnchor="end" fontSize="11" fill="var(--tenue)">{compacto(m)}</text>
            </g>
          ))}
          {filas.map((x, i) => {
            const x0 = M.izq + i * banda + (banda - barra * 2 - 4) / 2;
            const futuro = x.fecha > hoy;
            return (
              <g key={x.fecha} onMouseEnter={() => setHover(i)}>
                <rect x={M.izq + i * banda} y={M.arr} width={banda} height={altoP} fill="transparent" />
                <path d={forma(x0, y(x.anterior.total))} fill="var(--acento)" opacity={0.25} />
                <path d={forma(x0 + barra + 4, y(x.actual.total))} fill="var(--acento)" opacity={hover === null || hover === i ? 1 : 0.6} />
                <text x={M.izq + i * banda + banda / 2} y={H - 22} textAnchor="middle" fontSize="12" fontWeight={x.fecha === hoy ? 700 : 400}
                  fill={futuro ? "var(--borde)" : "var(--tenue)"}>{x.nombre}</text>
                <text x={M.izq + i * banda + banda / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--tenue)">{corta(x.fecha)}</text>
              </g>
            );
          })}
        </svg>
        {hover !== null && filas[hover] && (
          <div className="absolute pointer-events-none rounded border border-[var(--borde)] bg-[var(--panel)] shadow px-2 py-1 text-xs"
            style={{ left: `${((M.izq + hover * banda + banda / 2) / W) * 100}%`, top: 0, transform: "translateX(-50%)" }}>
            <div className="font-semibold">{filas[hover].nombre} {corta(filas[hover].fecha)}</div>
            <div>{$(filas[hover].actual.total)} · {filas[hover].actual.ventas} venta{filas[hover].actual.ventas === 1 ? "" : "s"}</div>
            <div className="text-[var(--tenue)]">Semana anterior ({corta(filas[hover].anterior.fecha)}): {$(filas[hover].anterior.total)}</div>
          </div>
        )}
      </div>
      <div className="flex gap-4 text-xs text-[var(--tenue)]">
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded-sm" style={{ background: "var(--acento)" }} />{titulo}</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded-sm opacity-25" style={{ background: "var(--acento)" }} />Semana anterior ({$(totalAnt)})</span>
      </div>
    </div>
  );
}
