"use client";
/** Edición de un producto existente. */
import { use, useEffect, useState } from "react";
import ProductoForm from "@/components/ProductoForm";
import { supabase, mensajeError } from "@/lib/supabase/client";
import { PRODUCTO_VACIO, ProductoForm as Datos, Presentacion } from "@/lib/productos";
import { EsqueletoFormulario } from "@/components/Esqueleto";

interface Fila {
  id: string; sku: string; nombre: string; formato: string | null; presentacion: Presentacion; unidad_base: string;
  piezas_por_caja: number | null; m2_por_caja: string | null; precio_m2: string | null; codigo_barras: string | null;
  comentarios: string | null; activo: boolean; tipo: "producto" | "servicio"; imagen_url: string | null; marcas: { nombre: string } | null; categorias: { nombre: string } | null;
  unidades_venta: { nombre: string; es_base: boolean; precios: { precio: string; lista_id: string }[] }[];
}

export default function EditarProducto({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const sb = supabase();
        const [{ data, error }, lp] = await Promise.all([
          sb.from("productos").select("id, sku, nombre, formato, presentacion, unidad_base, piezas_por_caja, m2_por_caja, precio_m2, codigo_barras, comentarios, activo, tipo, imagen_url, marcas(nombre), categorias(nombre), unidades_venta(nombre, es_base, precios(precio, lista_id))").eq("id", id).maybeSingle(),
          sb.from("listas_precios").select("id").eq("predeterminada", true).maybeSingle(),
        ]);
        if (error) throw error;
        if (!data) throw new Error("Producto no encontrado.");
        const p = data as unknown as Fila;
        const precio = (u?: Fila["unidades_venta"][number]) => u?.precios.find((x) => x.lista_id === lp.data?.id)?.precio ?? "";
        // Nombre/precio libre (0044): consulta aparte por si falta la migración
        const libres = await sb.from("productos").select("nombre_libre, precio_libre").eq("id", id).maybeSingle();
        const lib = (libres.error ? null : libres.data) as { nombre_libre: boolean; precio_libre: boolean } | null;
        // Bulto que también se vende por kilo (0071): consulta aparte por si falta la migración
        let kgq = await sb.from("productos").select("kg_por_bulto, empaque").eq("id", id).maybeSingle();
        if (kgq.error) kgq = await sb.from("productos").select("kg_por_bulto").eq("id", id).maybeSingle();   // sin 0072
        const kd = kgq.error ? null : kgq.data as { kg_por_bulto: string | null; empaque?: string | null } | null;
        const kg = kd?.kg_por_bulto ?? null, envase = kd?.empaque || "BULTO";
        const bulto = p.unidades_venta.find((u) => u.nombre === envase && !u.es_base);
        const caja = p.unidades_venta.find((u) => u.nombre === "CAJA" && !u.es_base);
        const base = p.unidades_venta.find((u) => u.es_base);
        setDatos({
          ...PRODUCTO_VACIO, id: p.id, sku: p.sku, nombre: p.nombre, formato: p.formato ?? "", presentacion: p.presentacion,
          unidad: p.unidad_base, marca: p.marcas?.nombre ?? "", categoria: p.categorias?.nombre ?? "",
          piezas_por_caja: p.piezas_por_caja?.toString() ?? "", m2_por_caja: p.m2_por_caja ? String(Number(p.m2_por_caja)) : "",
          precio_m2: p.precio_m2 ?? "", codigo_barras: p.codigo_barras ?? "", comentarios: p.comentarios ?? "", activo: p.activo,
          tipo: p.tipo, imagen_url: p.imagen_url, nombre_libre: !!lib?.nombre_libre, precio_libre: !!lib?.precio_libre,
          precio: p.presentacion === "unidad" ? precio(base) : "",
          ...(kg && p.presentacion === "unidad" ? { unidad: envase, kg_por_bulto: String(Number(kg)), precio_bulto: precio(bulto) } : {}),
          // Si el precio guardado no coincide con el calculado desde m² (sin redondeo), se escribió a mano
          ...(() => {
            if (p.presentacion !== "piso" || !p.precio_m2 || !p.m2_por_caja || !p.piezas_por_caja) return { precio_caja: "", precio_pieza: "" };
            const pc = precio(caja), pp = precio(base);
            const calcCaja = Number(p.m2_por_caja) * Number(p.precio_m2), calcPieza = calcCaja / p.piezas_por_caja;
            const difCaja = pc !== "" && Math.abs(Number(pc) - calcCaja) > 0.000001;
            const difPieza = pp !== "" && Math.abs(Number(pp) - (difCaja ? Number(pc) / p.piezas_por_caja : calcPieza)) > 0.000001;
            return difCaja || difPieza ? { precio_caja: String(Number(pc)), precio_pieza: difPieza ? String(Number(pp)) : "" } : { precio_caja: "", precio_pieza: "" };
          })(),
        });
      } catch (e) { setError(mensajeError(e)); }
    })();
  }, [id]);

  if (error) return <div className="p-5 text-[var(--peligro)]">{error}</div>;
  if (!datos) return <EsqueletoFormulario />;
  return <ProductoForm inicial={datos} esNuevo={false} />;
}
