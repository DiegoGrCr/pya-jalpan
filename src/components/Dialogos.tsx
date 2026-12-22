"use client";
/** Ventana única de confirmaciones y preguntas cortas (ver lib/dialogos.ts). */
import { useEffect, useRef, useState } from "react";
import { conectarDialogos, type Pregunta } from "@/lib/dialogos";

export default function Dialogos() {
  const [p, setP] = useState<Pregunta | null>(null);
  const [valor, setValor] = useState("");
  const [visible, setVisible] = useState(false);
  const responder = useRef<((r: string | null) => void) | null>(null);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    conectarDialogos((nueva) => new Promise((resolver) => {
      responder.current?.(null);   // si había otra abierta, se da por cancelada
      responder.current = resolver;
      setValor(nueva.valor ?? ""); setVisible(false); setP(nueva);
    }));
    return () => { conectarDialogos(null); responder.current?.(null); responder.current = null; };
  }, []);
  useEffect(() => { if (p && !ref.current?.open) ref.current?.showModal(); }, [p]);

  const terminar = (r: string | null) => { responder.current?.(r); responder.current = null; setP(null); };
  if (!p) return null;

  const [titulo, ...resto] = p.mensaje.split("\n");
  const detalle = resto.join("\n").trim();
  const limpio = p.campo === "contrasena" ? valor : valor.trim();
  const falta = p.tipo === "texto" && ((p.requerido && !limpio) || (p.minimo != null && limpio.length < p.minimo)
    || (p.campo === "numero" && !(Number(limpio) > 0)));
  return (
    <dialog ref={ref} aria-label={titulo} onCancel={(e) => { e.preventDefault(); terminar(null); }}
      onKeyDown={(e) => e.stopPropagation()}   // que F8, F9 o Esc no lleguen a la pantalla de atrás
      onClick={(e) => { if (e.target === e.currentTarget) terminar(null); }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-md bg-[var(--panel)] text-[var(--texto)] shadow-lg backdrop:bg-black/40">
      <form className="p-5 flex flex-col gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); if (!falta) terminar(limpio); }}>
        <h2 className="text-lg font-semibold break-words">{titulo}</h2>
        {detalle && <p className="whitespace-pre-line">{detalle}</p>}
        {p.tipo === "texto" && (
          <label>{p.etiqueta}
            <input className="campo" autoFocus value={valor} aria-label={p.etiqueta ?? titulo} onChange={(e) => setValor(e.target.value)}
              inputMode={p.campo === "numero" ? "decimal" : undefined} autoComplete={p.campo === "contrasena" ? "new-password" : "off"}
              type={p.campo === "contrasena" && !visible ? "password" : "text"} />
          </label>
        )}
        {p.campo === "contrasena" && <label><input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} /> Mostrar contraseña</label>}
        <div className="flex justify-end gap-2 mt-2">
          <button type="button" className="btn-secundario" onClick={() => terminar(null)}>{p.cancelar ?? "Cancelar"}</button>
          <button className="btn-primario" autoFocus={p.tipo === "confirmar"} disabled={falta} style={p.peligro ? { background: "var(--peligro)" } : undefined}>{p.aceptar ?? "Aceptar"}</button>
        </div>
      </form>
    </dialog>
  );
}
