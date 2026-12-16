-- =============================================================================
-- Categorías de gasto de la contadora (gastos fijos y variables; la lista está en src/lib/gastos.ts).
-- La categoría es texto libre: aquí los gastos ya registrados con las categorías anteriores pasan a las nuevas.
-- Las que se partieron en dos se deciden por el concepto (p. ej. «Papelería y limpieza»: cloro, fabuloso,
-- bolsas de basura… → Artículos de limpieza; lo demás → Papelería y útiles).
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

update public.retiros_caja set categoria = case categoria
    when 'Renta' then 'Rentas'
    when 'Sueldos' then 'Sueldos y salarios'
    when 'Fletes y transporte' then 'Flete'
    when 'Pago a proveedor' then 'Pago de material'
    when 'Otros' then 'Gastos generales'
    when 'Luz y agua' then case when concepto ~* 'agua|garraf' then 'Agua' else 'Electricidad' end
    when 'Mantenimiento' then case when concepto ~* 'veh[ií]cul|cami[oó]n|camioneta|carro|moto|llanta|aceite|afinaci|freno|refacci'
                                   then 'Mantenimiento de vehículos' else 'Gastos de instalación' end
    when 'Papelería y limpieza' then case when concepto ~* 'limpi|cloro|fabuloso|pinol|jab[oó]n|detergente|escoba|trapeador|recogedor|basura|desinfect|aromatiz|higi[eé]nic|toalla|franela|fibra|cubeta|axion|suavitel'
                                   then 'Artículos de limpieza' else 'Papelería y útiles' end
    else categoria end
 where tipo = 'gasto'
   and categoria in ('Renta', 'Sueldos', 'Fletes y transporte', 'Pago a proveedor', 'Otros', 'Luz y agua', 'Mantenimiento', 'Papelería y limpieza');

commit;
