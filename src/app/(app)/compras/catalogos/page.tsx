"use client";
/** Compras › Catálogos: los PDF de catálogo de todas las marcas y proveedores (0062), para consultarlos rápido. */
import Catalogos from "@/components/Catalogos";

export default function PaginaCatalogos() {
  return (
    <div className="p-3 sm:p-5 flex flex-col gap-4 max-w-4xl">
      <h1 className="text-xl font-semibold">Catálogos de marcas</h1>
      <p className="text-sm text-[var(--tenue)]">Los PDF de catálogo de cada marca. También se suben y consultan desde Compras › Proveedores.</p>
      <Catalogos />
    </div>
  );
}
