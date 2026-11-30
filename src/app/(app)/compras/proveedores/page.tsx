"use client";
/**
 * Compras › Proveedores: alta, edición y desactivación (guardar_proveedor). Un dato de contacto (teléfono),
 * las marcas (líneas) que maneja cada uno en un desplegable, y acceso a su catálogo (Productos filtrado por sus marcas).
 */
import { useCallback, useEffect, useState } from "react";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { DialogoProveedor, type Proveedor } from "@/components/DialogoProveedor";
import { BotonAccion } from "@/components/Iconos";
import Link from "next/link";
import Catalogos from "@/components/Catalogos";

export default function Proveedores() {
  const [filas, setFilas] = useState<Proveedor[]>([]);
  const [marcasDe, setMarcasDe] = useState<Record<string, { id: string; nombre: string }[]>>({});
  const [catalogo, setCatalogo] = useState<Proveedor | null>(null);
  const [texto, setTexto] = useState("");
  const [inactivos, setInactivos] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [editando, setEditando] = useState<Proveedor | null | undefined>(undefined);   // undefined = cerrado, null = nuevo
  const [msg, setMsg] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    const sb = supabase();
    let q = sb.from("proveedores").select("id, nombre, rfc, contacto, telefono, correo, dias_credito, activo").order("nombre");
    if (!inactivos) q = q.eq("activo", true);
    const { data, error } = await q;
    if (error) { setMsg(mensajeError(error)); return; }
    setFilas((data ?? []) as Proveedor[]);
    const pm = await sb.from("proveedor_marcas").select("proveedor_id, marcas(id, nombre)");
    const m: Record<string, { id: string; nombre: string }[]> = {};
    if (!pm.error) for (const x of (pm.data ?? []) as unknown as { proveedor_id: string; marcas: { id: string; nombre: string } | null }[])
      if (x.marcas) (m[x.proveedor_id] ??= []).push(x.marcas);
    for (const k of Object.keys(m)) m[k].sort((a, b) => a.nombre.localeCompare(b.nombre));
    setMarcasDe(m);
  }, [inactivos]);
  useEffect(() => { cargar(); }, [cargar]);

  const t = texto.trim().toLowerCase();
  const vis = t ? filas.filter((x) => `${x.nombre} ${x.rfc ?? ""} ${x.telefono ?? ""} ${x.contacto ?? ""} ${(marcasDe[x.id] ?? []).map((m) => m.nombre).join(" ")}`.toLowerCase().includes(t)) : filas;

  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold">Proveedores</h1>
        <button className="btn-primario" onClick={() => setEditando(null)}>+ Nuevo proveedor</button>
      </div>
      {msg && <div role="alert" className="rounded px-4 py-2 bg-amber-100 text-amber-900">{msg}</div>}
      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] p-3 flex flex-wrap gap-4 items-end text-sm">
        <label className="flex-1 min-w-[220px]">Buscar<input className="campo" placeholder="Nombre, RFC, teléfono o marca" value={texto} onChange={(e) => setTexto(e.target.value)} /></label>
        <label><input type="checkbox" checked={inactivos} onChange={(e) => setInactivos(e.target.checked)} /> Ver inactivos</label>
      </section>
      <section className="bg-[var(--panel)] rounded-md border border-[var(--borde)] overflow-x-auto">
        <table className="w-full text-sm min-w-[760px]">
          <thead style={{ color: "var(--acento)" }}><tr className="text-left border-b border-[var(--borde)]">
            <th className="p-2 font-normal">Nombre</th><th className="font-normal">RFC</th><th className="font-normal">Teléfono</th>
            <th className="font-normal">Correo</th><th className="font-normal">Marcas que maneja</th><th className="font-normal text-right pr-2">Días crédito</th><th className="pr-2" /></tr></thead>
          <tbody>
            {vis.map((x) => {
              const ms = (marcasDe[x.id] ?? []).map((m) => m.nombre);
              return (
                <tr key={x.id} className="border-b border-[var(--borde)] align-top">
                  <td className="p-2">{x.nombre}{!x.activo && <span className="text-[var(--tenue)]"> (inactivo)</span>}</td>
                  <td className="py-2">{x.rfc ?? "—"}</td>
                  <td className="py-2">{x.telefono || x.contacto || "—"}</td>
                  <td className="py-2">{x.correo ?? "—"}</td>
                  <td className="py-2 pr-2">
                    {!ms.length ? <span className="text-[var(--tenue)]">—</span> : (
                      <button className="text-left" aria-expanded={abierto === x.id} onClick={() => setAbierto(abierto === x.id ? null : x.id)}>
                        <span className="text-[var(--acento)] underline">{ms.length} marca{ms.length === 1 ? "" : "s"}</span> <span className="text-[var(--tenue)]">{abierto === x.id ? "▲" : "▼"}</span>
                        {abierto === x.id
                          ? <span className="flex flex-wrap gap-1 mt-1">{ms.map((m) => <span key={m} className="px-1.5 rounded bg-[var(--resalte)] text-xs">{m}</span>)}</span>
                          : <span className="block text-xs text-[var(--tenue)] truncate max-w-[16rem]">{ms.join(", ")}</span>}
                      </button>
                    )}
                  </td>
                  <td className="py-2 text-right pr-2">{x.dias_credito}</td>
                  <td className="pr-2 py-1 text-right whitespace-nowrap"><span className="inline-flex gap-1">
                    <button className="px-2 h-7 rounded border border-[var(--acento)] text-[var(--acento)] text-xs hover:bg-[var(--resalte)]" title={`Catálogos en PDF de ${x.nombre}`}
                      onClick={() => setCatalogo(x)}>Catálogos</button>
                    <BotonAccion tipo="editar" titulo={`Editar ${x.nombre}`} onClick={() => setEditando(x)} />
                  </span></td>
                </tr>
              );
            })}
            {!vis.length && <tr><td colSpan={7} className="p-6 text-center text-[var(--tenue)]">No hay proveedores. Da de alta el primero con “+ Nuevo proveedor”.</td></tr>}
          </tbody>
        </table>
      </section>
      {catalogo && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onClick={() => setCatalogo(null)}>
          <div role="dialog" aria-label="Catálogos del proveedor" className="bg-[var(--panel)] rounded-md shadow-lg w-full max-w-2xl p-5 max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-start gap-3 mb-3">
              <div>
                <h2 className="text-lg font-semibold">Catálogos de {catalogo.nombre}</h2>
                <p className="text-xs text-[var(--tenue)]">De sus marcas: {(marcasDe[catalogo.id] ?? []).map((m) => m.nombre).join(", ") || "ninguna asignada"}</p>
              </div>
              <button className="text-xl leading-none text-[var(--tenue)]" aria-label="Cerrar" onClick={() => setCatalogo(null)}>✕</button>
            </div>
            <Catalogos proveedor={{ id: catalogo.id, nombre: catalogo.nombre, marcas: marcasDe[catalogo.id] ?? [] }} />
            <div className="mt-3 text-sm text-right"><Link className="underline" href={`/compras/productos?proveedor=${catalogo.id}`}>Ver los productos de sus marcas en el sistema →</Link></div>
          </div>
        </div>
      )}
      {editando !== undefined && (
        <DialogoProveedor inicial={editando} alCerrar={() => setEditando(undefined)} alGuardar={() => { setEditando(undefined); cargar(); }} />
      )}
    </div>
  );
}
