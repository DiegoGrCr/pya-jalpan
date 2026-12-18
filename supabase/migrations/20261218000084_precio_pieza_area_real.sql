-- Precio por pieza con el área real de la pieza (como en el catálogo de Inventarios):
--   caja  = m² que cubre la caja × precio por m²   (igual que antes)
--   pieza = área de la pieza (ancho × alto del formato, p. ej. 60.5x60.5 = 0.366025 m²) × precio por m²
--           si el formato no trae medida, como antes: m² por caja ÷ piezas.
-- El formato guarda la medida real; el SKU automático usa la medida redondeada (20.1x30.2 → 2030, 60.5x60.5 → 6060).
-- Los precios por pieza que se habían calculado solos se recalculan, solo si la medida cuadra con los m² por caja
-- (diferencia de 10 % o menos; si no, suele ser un error de captura y se deja como estaba). Los capturados a mano no se tocan.
-- Se puede ejecutar más de una vez.

/** Área de la pieza en m² según el formato en cm ('60.5x60.5' → 0.366025); null si no trae medida */
create or replace function public.area_formato(p_formato text)
returns numeric language sql immutable as $$
  select (m[1]::numeric * m[2]::numeric / 10000)
    from (select regexp_match(coalesce(p_formato, ''), '^\s*(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)') as m) x
   where m is not null and m[1]::numeric > 0 and m[2]::numeric > 0;
$$;

/** Medida para el SKU: cada lado redondeado y, si queda a 1 de un múltiplo de 5, al múltiplo (60.6 → 60, 17.8 → 18, 30.8 → 30) */
create or replace function public.formato_sku(p_formato text)
returns text language sql immutable as $$
  select case when m is null
              then nullif(left(regexp_replace(lower(coalesce(p_formato,'')), '[^0-9]', '', 'g'), 8), '')
              else left((select string_agg(case when v = trunc(v) then v::int::text
                                                when abs(round(v) - 5 * round(round(v) / 5)) <= 1 then (5 * round(round(v) / 5))::int::text
                                                else round(v)::int::text end, '' order by i)
                           from unnest(array[m[1]::numeric, m[2]::numeric]) with ordinality as t(v, i)), 8) end
    from (select regexp_match(coalesce(p_formato, ''), '^\s*(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)') as m) x;
$$;

-- guardar_producto: igual que en 0072, salvo el precio por pieza
create or replace function public.guardar_producto(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := nullif(p->>'id','')::uuid;
  v_ant productos%rowtype;
  v_pres text := coalesce(nullif(p->>'presentacion',''), 'unidad');
  v_nombre text := trim(coalesce(p->>'nombre',''));
  v_marca uuid := marca_por_nombre(p->>'marca');
  v_cat uuid := categoria_por_nombre(p->>'categoria');
  v_formato text := nullif(trim(p->>'formato'),'');
  v_sku text := nullif(upper(trim(p->>'sku')),'');
  v_unidad text := upper(coalesce(nullif(trim(p->>'unidad'),''), 'PIEZA'));
  v_piezas int := nullif(p->>'piezas_por_caja','')::int;
  v_m2 numeric := nullif(p->>'m2_por_caja','')::numeric;
  v_pm2 numeric := nullif(p->>'precio_m2','')::numeric;
  v_lista uuid; v_caja uuid; v_base uuid; v_um2 uuid;
  v_pcaja numeric; v_ppieza numeric; v_precio numeric;
  v_nuevo boolean := v_id is null;
  v_tipo text := coalesce(nullif(p->>'tipo',''), 'producto');
  v_kg numeric := nullif(p->>'kg_por_bulto','')::numeric;   -- 0071: bulto que también se vende por kilo
  v_bulto uuid; v_sin_uso boolean := true; v_cambia_unidad boolean := false;
  v_emp text;                       -- 0072: envase que también se vende por kilo (BULTO, BOTE, CAJA, CUBETA, SACO)
  v_solo_inicial boolean := false;  -- 0072: su único uso es la carga inicial de inventario
  v_factor numeric := 1;            -- 0072: conversión de la existencia inicial a la nueva unidad base
begin
  perform exigir(v_tipo in ('producto','servicio'), 'Tipo no válido');
  perform exigir(tiene_permiso('editar_productos'), 'No tienes permiso para dar de alta o editar productos');
  perform exigir(v_pres in ('piso','unidad'), 'Presentación no válida');
  perform exigir(coalesce((p->>'iva_tasa')::numeric, 0) in (0, 0.08, 0.16), 'Tasa de IVA no válida');
  select id into v_lista from listas_precios where predeterminada;
  perform exigir(v_lista is not null, 'No hay lista de precios predeterminada');

  if v_pres = 'piso' then
    perform exigir(v_piezas is not null, 'Piso: indica las piezas por caja');
    perform exigir(v_m2 is not null, 'Piso: indica los m² por caja');
    v_unidad := 'PIEZA';
  else
    perform exigir(v_unidad ~ '^[A-Z0-9]{1,10}$', 'Unidad no válida (p. ej. PIEZA, BULTO, KG)');
  end if;

  -- Bulto que también se vende por kilo: el inventario se lleva en KG y el BULTO es otra unidad de venta
  if v_kg is not null then
    perform exigir(v_pres = 'unidad' and v_unidad in ('BULTO','BOTE','CAJA','CUBETA','SACO','KG'),
                   'La venta por kilo solo aplica a productos por bulto, bote, caja, cubeta o saco');
    perform exigir(v_kg > 0, 'Kilos por envase: número mayor a 0');
    v_emp := case when v_unidad = 'KG' then upper(coalesce(nullif(trim(p->>'empaque'),''), 'BULTO')) else v_unidad end;
    perform exigir(v_emp in ('BULTO','BOTE','CAJA','CUBETA','SACO'), 'Envase no válido');
    v_unidad := 'KG';
  end if;

  if not v_nuevo then
    select * into v_ant from productos where id = v_id for update;
    perform exigir(v_ant.id is not null, 'Producto no encontrado');
    -- 0071: cómo se vende (presentación / unidad / por kilo) se puede cambiar mientras el producto no tenga ningún uso
    v_sin_uso := not exists (select 1 from movimientos where producto_id = v_id)
             and not exists (select 1 from venta_partidas where producto_id = v_id)
             and not exists (select 1 from cotizacion_partidas where producto_id = v_id)
             and not exists (select 1 from apartado_partidas where producto_id = v_id)
             and not exists (select 1 from entrada_partidas where producto_id = v_id)
             and not exists (select 1 from traspaso_partidas where producto_id = v_id)
             and not exists (select 1 from ajuste_partidas where producto_id = v_id);
    v_cambia_unidad := v_ant.presentacion <> v_pres or v_ant.unidad_base <> v_unidad
                       or (v_ant.kg_por_bulto is null) <> (v_kg is null);
    -- 0072: si lo único que tiene es la carga inicial de inventario, también se puede (la existencia se convierte)
    if v_cambia_unidad and not v_sin_uso then
      v_solo_inicial := v_ant.presentacion = 'unidad' and v_pres = 'unidad'
        and not exists (select 1 from venta_partidas where producto_id = v_id)
        and not exists (select 1 from cotizacion_partidas where producto_id = v_id)
        and not exists (select 1 from apartado_partidas where producto_id = v_id)
        and not exists (select 1 from entrada_partidas where producto_id = v_id)
        and not exists (select 1 from traspaso_partidas where producto_id = v_id)
        and not exists (select 1 from movimientos where producto_id = v_id and tipo <> 'inventario_inicial')
        and not exists (select 1 from ajuste_partidas ap join ajustes a on a.id = ap.ajuste_id
                         where ap.producto_id = v_id and a.origen <> 'inventario_inicial')
        and not exists (select 1 from existencias where producto_id = v_id and apartado <> 0);
      v_factor := case when v_ant.kg_por_bulto is null and v_kg is not null then v_kg          -- envases → kilos
                       when v_ant.kg_por_bulto is not null and v_kg is null then 1 / v_ant.kg_por_bulto   -- kilos → envases
                       else 1 end;
    end if;
    perform exigir(not v_cambia_unidad or v_sin_uso or v_solo_inicial,
                   'Este producto ya tiene ventas, cotizaciones, apartados o movimientos de inventario: no se puede cambiar cómo se vende; da de alta uno nuevo');
    if not (p ? 'tipo') then v_tipo := v_ant.tipo; end if;
    perform exigir(v_tipo = v_ant.tipo or not exists (select 1 from movimientos where producto_id = v_id),
                   'Este producto ya tiene movimientos de inventario; no se puede cambiar entre producto y servicio');
  end if;

  if v_sku is null then
    v_sku := case when v_nuevo then generar_sku(v_marca, v_cat, v_formato) else v_ant.sku end;
  end if;
  perform exigir(v_sku ~ '^[A-Z0-9][A-Z0-9._/-]{0,39}$', 'SKU no válido: ' || v_sku);
  if length(v_nombre) = 0 then   -- sin descripción: marca + formato + SKU
    v_nombre := concat_ws(' ', (select nombre from marcas where id = v_marca), v_formato, v_sku);
  end if;
  perform exigir(not exists (select 1 from productos where sku = v_sku and id is distinct from v_id), 'Ya existe un producto con el SKU ' || v_sku);
  perform exigir(nullif(trim(p->>'codigo_barras'),'') is null or not exists (
                   select 1 from productos where codigo_barras = trim(p->>'codigo_barras') and id is distinct from v_id),
                 'Ese código de barras ya está en otro producto');

  if v_nuevo then
    insert into productos (sku, codigo_barras, nombre, descripcion, categoria_id, marca_id, tipo, imagen_url, activo,
                           unidad_base, clave_sat_prodserv, clave_sat_unidad, iva_tasa, permite_fraccion,
                           formato, presentacion, piezas_por_caja, m2_por_caja, precio_m2, comentarios, nombre_libre, precio_libre, kg_por_bulto, empaque)
    values (v_sku, nullif(trim(p->>'codigo_barras'),''), v_nombre, nullif(trim(p->>'descripcion'),''), v_cat, v_marca,
            v_tipo, nullif(trim(p->>'imagen_url'),''), coalesce((p->>'activo')::boolean, true),
            v_unidad, coalesce(nullif(trim(p->>'clave_sat_prodserv'),''), case when v_pres = 'piso' then '30161602' else '01010101' end),
            case v_unidad when 'PIEZA' then 'H87' when 'KG' then 'KGM' when 'LITRO' then 'LTR' when 'METRO' then 'MTR'
                          when 'M2' then 'MTK' when 'ROLLO' then 'XRO' when 'BULTO' then 'XBG' when 'CAJA' then 'XBX' when 'BOTE' then 'XBJ' when 'CUBETA' then 'XBJ' when 'SACO' then 'XSA'
                          when 'SERVICIO' then 'E48' when 'VIAJE' then 'E48' else 'H87' end,
            coalesce((p->>'iva_tasa')::numeric, 0), coalesce((p->>'permite_fraccion')::boolean, v_unidad in ('KG','LITRO','METRO','M2')),
            v_formato, v_pres, v_piezas, v_m2, v_pm2, nullif(trim(p->>'comentarios'),''),
            coalesce((p->>'nombre_libre')::boolean, false), coalesce((p->>'precio_libre')::boolean, false), v_kg, v_emp)
    returning id into v_id;   -- el trigger crea la unidad base
  else
    update productos set sku = v_sku, codigo_barras = nullif(trim(p->>'codigo_barras'),''), nombre = v_nombre,
           descripcion = nullif(trim(p->>'descripcion'),''), categoria_id = v_cat, marca_id = v_marca,
           imagen_url = coalesce(nullif(trim(p->>'imagen_url'),''), imagen_url),
           activo = coalesce((p->>'activo')::boolean, activo),
           clave_sat_prodserv = coalesce(nullif(trim(p->>'clave_sat_prodserv'),''), clave_sat_prodserv),
           iva_tasa = coalesce((p->>'iva_tasa')::numeric, iva_tasa),
           formato = v_formato, piezas_por_caja = v_piezas, m2_por_caja = v_m2,
           precio_m2 = case when v_pres = 'piso' then coalesce(v_pm2, precio_m2) end,
           presentacion = v_pres, unidad_base = v_unidad, kg_por_bulto = v_kg, empaque = v_emp,
           costo_promedio = round(costo_promedio / v_factor, 6), ultimo_costo = round(ultimo_costo / v_factor, 6),
           clave_sat_unidad = case when v_cambia_unidad then case v_unidad when 'PIEZA' then 'H87' when 'KG' then 'KGM' when 'LITRO' then 'LTR' when 'METRO' then 'MTR'
                                when 'M2' then 'MTK' when 'ROLLO' then 'XRO' when 'BULTO' then 'XBG' when 'CAJA' then 'XBX' when 'BOTE' then 'XBJ' when 'CUBETA' then 'XBJ' when 'SACO' then 'XSA'
                                when 'SERVICIO' then 'E48' when 'VIAJE' then 'E48' else 'H87' end else clave_sat_unidad end,
           permite_fraccion = case when v_cambia_unidad then v_unidad in ('KG','LITRO','METRO','M2') else permite_fraccion end,
           comentarios = nullif(trim(p->>'comentarios'),''), tipo = v_tipo,
           nombre_libre = coalesce((p->>'nombre_libre')::boolean, nombre_libre),
           precio_libre = coalesce((p->>'precio_libre')::boolean, precio_libre), actualizado_en = now()
     where id = v_id;
  end if;

  -- 0071: si cambió cómo se vende (sin uso), la unidad base toma el nuevo nombre y se quitan las que ya no aplican
  if not v_nuevo and v_cambia_unidad then
    -- primero se quitan las que ya no aplican (para que el nombre quede libre), luego se renombra la base
    delete from unidades_venta where producto_id = v_id and not es_base
       and ((v_pres <> 'piso' and nombre in ('CAJA','M2'))
            or (nombre = coalesce(v_ant.empaque, 'BULTO') and nombre is distinct from v_emp)
            or nombre = v_unidad);
    update unidades_venta set nombre = v_unidad, factor = 1,
           clave_sat_unidad = (select clave_sat_unidad from productos where id = v_id)
     where producto_id = v_id and es_base;
  end if;
  -- 0072: solo tenía la carga inicial: su existencia y su kardex pasan a la nueva unidad (p. ej. 78 botes → 390 kg)
  if v_solo_inicial and v_factor <> 1 then
    update existencias set cantidad = cantidad * v_factor where producto_id = v_id;
    update ajuste_partidas set cantidad_base = cantidad_base * v_factor where producto_id = v_id;
    alter table movimientos disable trigger movimientos_inmutable;
    update movimientos set cantidad = cantidad * v_factor, saldo = saldo * v_factor,
           costo_unitario = round(costo_unitario / v_factor, 6),
           nota = concat_ws(' · ', nota, 'convertido a ' || v_unidad)
     where producto_id = v_id;
    alter table movimientos enable trigger movimientos_inmutable;
  end if;
  -- 0072: cambió el envase (p. ej. BULTO → BOTE) con el producto ya por kilo
  if not v_nuevo and v_emp is not null and v_ant.kg_por_bulto is not null and coalesce(v_ant.empaque, 'BULTO') <> v_emp then
    update unidades_venta set nombre = v_emp, clave_sat_unidad = case v_emp when 'BULTO' then 'XBG' when 'CAJA' then 'XBX' when 'SACO' then 'XSA' else 'XBJ' end
     where producto_id = v_id and not es_base and nombre = coalesce(v_ant.empaque, 'BULTO')
       and not exists (select 1 from unidades_venta x where x.producto_id = v_id and x.nombre = v_emp);
  end if;

  select id into v_base from unidades_venta where producto_id = v_id and es_base;

  if v_pres = 'piso' then
    insert into unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
    values (v_id, 'CAJA', v_piezas, false, 'XBX', 1)
    on conflict (producto_id, nombre) do update set factor = excluded.factor, activa = true
    returning id into v_caja;
    -- M2: se vende por metro cuadrado; factor = piezas por m² (la cantidad se ajusta a piezas completas)
    insert into unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
    values (v_id, 'M2', v_piezas / v_m2, false, 'MTK', 3)
    on conflict (producto_id, nombre) do update set factor = excluded.factor, activa = true
    returning id into v_um2;
    update unidades_venta set orden = 2 where id = v_base;
    -- Precios: capturados, o calculados desde el precio por m²
    v_pcaja  := coalesce(nullif(p->>'precio_caja','')::numeric, v_m2 * v_pm2);   -- sin redondear (ver 0016)
    -- 0084: pieza = área real de la pieza (ancho × alto del formato) × precio m², sin redondear; sin medida en el
    -- formato, m² por caja ÷ piezas; si la caja se capturó a mano, caja ÷ piezas
    v_ppieza := coalesce(nullif(p->>'precio_pieza','')::numeric,
                         case when nullif(p->>'precio_caja','') is null and v_pm2 is not null
                              then coalesce(area_formato(v_formato), v_m2 / v_piezas) * v_pm2 else v_pcaja / v_piezas end);
    -- Sin precio: el producto se da de alta igual (se captura después); si ya tenía, se conserva
    if v_pcaja is not null then
      perform exigir(v_pcaja >= 0 and v_ppieza >= 0, 'El precio no puede ser negativo');
      insert into precios (lista_id, unidad_venta_id, precio)
      values (v_lista, v_caja, v_pcaja), (v_lista, v_base, v_ppieza), (v_lista, v_um2, coalesce(v_pm2, v_pcaja / v_m2))
      on conflict (lista_id, unidad_venta_id) do update set precio = excluded.precio, actualizado_en = now();
    end if;
  else
    v_precio := nullif(p->>'precio','')::numeric;
    if v_precio is not null then
      perform exigir(v_precio >= 0, 'El precio no puede ser negativo');
      insert into precios (lista_id, unidad_venta_id, precio) values (v_lista, v_base, v_precio)
      on conflict (lista_id, unidad_venta_id) do update set precio = excluded.precio, actualizado_en = now();
    end if;
    -- 0071/0072: el envase (bulto, bote, caja…) con su propio precio; el precio de arriba es el del kilo
    if v_kg is not null then
      insert into unidades_venta (producto_id, nombre, factor, es_base, clave_sat_unidad, orden)
      values (v_id, v_emp, v_kg, false, case v_emp when 'BULTO' then 'XBG' when 'CAJA' then 'XBX' when 'SACO' then 'XSA' else 'XBJ' end, 1)
      on conflict (producto_id, nombre) do update set factor = excluded.factor, activa = true
      returning id into v_bulto;
      update unidades_venta set orden = 2 where id = v_base;
      if nullif(p->>'precio_bulto','') is not null then
        perform exigir((p->>'precio_bulto')::numeric >= 0, 'El precio no puede ser negativo');
        insert into precios (lista_id, unidad_venta_id, precio) values (v_lista, v_bulto, (p->>'precio_bulto')::numeric)
        on conflict (lista_id, unidad_venta_id) do update set precio = excluded.precio, actualizado_en = now();
      end if;
    end if;
  end if;

  perform registrar_bitacora(case when v_nuevo then 'crear' else 'actualizar' end, 'productos', v_id::text,
                             case when v_nuevo then null else to_jsonb(v_ant) end, p);
  return jsonb_build_object('producto_id', v_id, 'sku', v_sku, 'nuevo', v_nuevo);
end $$;

revoke execute on function public.guardar_producto(jsonb) from public, anon;
grant execute on function public.guardar_producto(jsonb) to authenticated;
revoke execute on function public.area_formato(text), public.formato_sku(text) from public, anon;
grant execute on function public.area_formato(text), public.formato_sku(text) to authenticated;

-- Pisos que ya están: el precio por pieza que se calculó solo (m² por caja ÷ piezas × precio m²) pasa a área real × precio m²
update public.precios pr set precio = area_formato(p.formato) * p.precio_m2, actualizado_en = now()
  from public.unidades_venta uv join public.productos p on p.id = uv.producto_id
 where pr.unidad_venta_id = uv.id and uv.es_base and p.presentacion = 'piso'
   and p.precio_m2 is not null and p.piezas_por_caja > 0 and area_formato(p.formato) is not null
   and abs(pr.precio - p.m2_por_caja / p.piezas_por_caja * p.precio_m2) < 0.000001
   and abs(area_formato(p.formato) - p.m2_por_caja / p.piezas_por_caja) <= 0.10 * (p.m2_por_caja / p.piezas_por_caja)
   and pr.precio <> area_formato(p.formato) * p.precio_m2;
