# Navegación, pedidos y estadísticas

## Estadísticas Tienda: archivo de ventas por producto

El menú de administrador incluye «Estadísticas Tienda», junto a Resumen Semanal, con una ruta propia `/estadisticas-tienda`. Permite consultar un día, una semana de lunes a domingo, un mes o un año, y ordenar los 50 productos más vendidos por importe o por cantidad. Muestra evolución temporal, unidades netas e importe final de las líneas después de descuentos y devoluciones, sin sumar pagos, impuestos ni total del ticket otra vez. Usa la cuenta Loyverse de Tienda independientemente del selector global de negocio. Las jornadas son de 07:00 a 07:00 Europe/Madrid, como en las cajas y pedidos bocatas.

Se almacenan permanentemente en MySQL los totales diarios de todos los productos y variantes, separados por tienda de origen; el límite de 50 solo afecta al ranking visible. Una segunda tabla registra qué jornadas se han leído completas, cuáles siguen siendo provisionales y cuándo se sincronizaron. Las reimportaciones sustituyen los totales del periodo de forma atómica, sin sumar duplicados ni eliminar datos de otras fechas. Una lectura incompleta o fallida no sobrescribe el archivo. Los días sin datos importados no se presentan como cero: se muestra cobertura y aviso de histórico incompleto. La jornada actual se identifica como provisional.

La API de la cuenta, comprobada el 27/12/2026, rechaza tickets de hace más de 31 días con PAYMENT_REQUIRED y solicita Unlimited Sales History. El archivo local permanece consultable después de ese plazo. No se contrata ningún plan ni se promete recuperar periodos que Loyverse no facilite. Al abrir la nueva pantalla se conservan los últimos 30 días accesibles mediante bloques de hasta siete jornadas, sin bloquear la consulta de lo ya archivado; se evita repetir la sincronización durante una hora. Hay actualización manual y recuperación de un periodo seleccionado en bloques, con progreso y errores visibles. El usuario debe mantener abierta la pantalla durante esa importación; no se instala una tarea programada ni se promete guardar datos mientras nadie abra la aplicación. Una interrupción conserva los bloques ya guardados.

La exportación CSV contiene todos los registros diarios del periodo consultado, no solo el top 50, con fecha, tienda de origen, identificadores, nombre, SKU, unidades e importe. Las tablas son consultables y exportables directamente desde MySQL. Se proporciona SQL idempotente que crea únicamente las nuevas tablas para el VPS. La mejora no modifica inventario, pedidos, cajas, facturas ni Cloudbeds. Todos los endpoints se protegen para administradores y el diseño se adapta a móvil.

## Dashboard de administración: comparativo mensual de cajas

El dashboard del administrador muestra el acumulado del mes actual hasta hoy (Europe/Madrid), separado para Hostel y Tienda, aunque el selector global esté en un único negocio. Es independiente del filtro de periodo del resto de indicadores. Suma las Z de cajas cerradas registradas, sin borradores, fechas futuras, otros ingresos ni la X provisional.

Para cada negocio muestra gráfico, importes y porcentajes frente al mismo mes de los cinco años anteriores, con el año en curso primero y los anteriores de más reciente a más antiguo. «Mes completo» distingue los históricos completos del actual parcial; «Hasta el mismo día» usa solo el desglose diario disponible o un mes ya completo, sin prorratear. Los ausentes son «Sin datos», no cero; no se calcula porcentaje con base cero ni se suman entre sí histórico mensual y cierres diarios. Solo administradores, responsive y sin consultas nuevas a Cloudbeds o Loyverse para esos cálculos.

## Pedidos e Inventario

El único menú «Pedidos e Inventario» incluye Inventario, Faltantes, Pedidos Generales, Bocatas, Artículos Costco y Pedidos Costco. Faltantes conserva datos, acciones y ruta anterior. El catálogo permite buscar por nombre, categoría, REF o handle, filtrar categoría y stock, ordenar y limpiar filtros; conserva exportación CSV y todas las acciones existentes. Se adapta a móvil.

Pedidos Bocatas muestra en pequeño bajo cada nombre las unidades netas vendidas de lunes a domingo de la semana civil anterior, incluidas ventas del fin de semana, usando el artículo/variante vinculados a Loyverse y jornadas 07:00–07:00. El periodo no depende de la fecha del pedido. Indica fechas, descuenta devoluciones y excluye anulados; sin vínculo se indica «Sin vincular», y los errores no se convierten en cero. No modifica stock, cantidades, guardado ni copia. Consulta conjunta con caché corta, sin consultas periódicas.

## Cloudbeds y Loyverse

«Importaciones externas» no aparece en el menú principal, pero conserva ruta, credenciales, datos y servicios. Cajas, disponibilidad del hostel, dashboard y sincronización de stock mantienen sus integraciones existentes. No se altera la lógica de reservas Cloudbeds.

## Identificación de versión

La interfaz mantiene la versión y fecha/hora de preparación de cada entrega.
