-- =============================================================================
-- Formato nuevo de la remisión (hoja carta)
--  * empresa.nombre_comercial: nombre grande del encabezado (arriba de la razón social y el RFC).
--  * empresa.logo_principal: logotipo del encabezado (data URL). Los logotipos de marcas (empresa.logos) van al pie.
--  * Condiciones generales por secciones: un título por línea y cada párrafo en su línea; las secciones se
--    separan con una línea vacía. Se reemplaza el texto anterior solo si sigue siendo el de siempre
--    (empieza con «CONDICIONES GENERALES:»); si ya se editó, no se toca.
-- Se puede ejecutar más de una vez.
-- =============================================================================
begin;

alter table public.empresa add column if not exists nombre_comercial text;
alter table public.empresa add column if not exists logo_principal text;
alter table public.empresa drop constraint if exists empresa_logo_principal_check;
alter table public.empresa add constraint empresa_logo_principal_check
  check (logo_principal is null or (logo_principal like 'data:image/%' and length(logo_principal) <= 700000));

update public.empresa set nombre_comercial = 'Pisos y Azulejos de Jalpan'
 where id = 1 and nullif(trim(nombre_comercial), '') is null;

update public.empresa set condiciones_venta = $c$Material
Los materiales cerámicos se fabrican a altas temperaturas y pueden variar en tono y calibre. Verifique que todas las cajas de 1a sean del mismo tono y calibre antes de instalar; una vez instalado no se aceptan reclamaciones.
Los productos de 2a pueden variar en apariencia, tono y calibre fuera de los estándares establecidos.
Para su correcta instalación siga las instrucciones señaladas.
Revise el material al recibirlo: no se aceptan reclamaciones posteriores por roturas, abolladuras o faltantes.

Cambios y devoluciones
Después de 30 días de la fecha de factura no se aceptan cambios ni devoluciones.
El cliente tiene 30 días después de la compra para un reembolso en efectivo; si excede el tiempo, solo se le podrá cambiar el material y/o tomar a consignación.
Toda devolución o cancelación que origine devolución de dinero causará un 10% por gastos administrativos.
No hay cancelación ni devolución de pagos con tarjeta de crédito.
No hay devolución de productos OUTLET ni de los descontinuados en el lapso en que el cliente no los recogió.

Entrega
La entrega se hará salvo buen cobro de cheque.
Las entregas o envíos foráneos son libres de maniobras.
A domicilio se descarga en planta baja, NO segundos pisos, y hasta 6 m de distancia, siempre que el área sea segura y el terreno no represente algún peligro.

Almacenaje
Si el cliente no recoge después de 30 días de la compra y/o del aviso de entrega pendiente (facturas de años anteriores), se cobrarán $100 (cien pesos 00/100 M.N.) por semana.
Después de 90 días no nos hacemos responsables del producto pendiente por entrega.$c$
 where id = 1 and condiciones_venta like 'CONDICIONES GENERALES:%';

commit;
