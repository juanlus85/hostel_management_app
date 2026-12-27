# Arquitectura de navegación y estadísticas

Se mantienen React, TypeScript, componentes shadcn/Tailwind, tRPC, Drizzle y MySQL. Las mejoras reutilizan el estilo existente y los permisos de administrador; no afectan a reservas de Cloudbeds ni a las acciones operativas.

## Estadísticas Tienda

Nueva página `client/src/pages/EstadisticasTienda.tsx`, ruta `/estadisticas-tienda` y acceso junto a Resumen Semanal en `DashboardLayout`. Usa `storeSalesHistory.get`, `storeSalesHistory.sync` y `storeSalesHistory.exportCsv`, todos con `adminProcedure`. No depende del selector global de negocio. Filtros Día/Semana/Mes/Año, agrupación temporal diario/semanal/mensual/anual, ranking de hasta 50 por importe o unidades, cobertura de jornadas y CSV de todos los registros diarios del periodo. En móvil, filtros y tarjetas se apilan y la tabla conserva scroll interno.

`shared/storeSalesHistory.ts` define tipos y funciones puras. `buildStoreSalesDaily(receipts, fromDate, toDate, asOfDate)` devuelve `{rows, days}`. Una fila diaria tiene `sourceStoreId, businessDate, itemId, variantId, productHandle, name, sku, quantity, amount`; una jornada tiene `businessDate, status: complete|partial, receiptCount`. Se deduplican tickets, se excluyen anulados, se restan devoluciones una sola vez y se usan céntimos y milésimas de unidad. Se identifica por artículo/variante, no por nombres. Reutiliza los handles del inventario y las jornadas locales existentes. La ausencia de campos imprescindibles invalida el bloque para no guardar un cero engañoso.

`buildStoreSalesReport(rows, days, input)` recibe `{fromDate,toDate,groupBy:day|week|month|year,sortBy:amount|quantity}` y devuelve `{fromDate,toDate,totals:{quantity:number|null,amount:number|null},products:[{key,productHandle,itemId,variantId,name,sku,quantity,amount}],trend:[{period,startDate,endDate,quantity:number|null,amount:number|null,coveredDays,expectedDays}],coverage:{expectedDays,completeDays,partialDays,missingDays,firstDate:string|null,lastDate:string|null,lastSyncedAt:string|null},availableYears:number[]}`. El ranking se limita después de sumar todo el periodo; totales y evolución incluyen todos los productos. Sin cobertura, importes son null. La semana agrupa lunes-domingo; no se inventan datos para jornadas ausentes. `buildStoreSalesCsv(rows)` exporta todos los registros diarios.

`server/storeSalesHistory.ts` conserva el archivo en dos tablas nuevas: `store_product_sales_daily` y `store_sales_sync_days`. Drizzle las declara en `drizzle/schema.ts`; `drizzle/migrations/store_sales_history.sql` crea solo esas tablas con CREATE TABLE IF NOT EXISTS. `store_product_sales_daily` tiene clave única por tienda de origen, fecha, artículo y variante; `store_sales_sync_days` tiene fecha única. Se reimportan bloques de hasta siete jornadas en una transacción, sustituyendo solo sus fechas y actualizando cobertura. Antes de escribir se exige lectura completa con `fetchLoyverseReceipts(...,{requireComplete:true})`. API fallida o paginación truncada no modifica el archivo. La jornada vigente se recorta a ahora y permanece parcial. Se serializan las escrituras o se bloquean filas de cobertura en orden estable para evitar reimportaciones concurrentes inconsistentes. Una lectura parcial no degrada una jornada ya completa.

Contratos del servicio: `syncStoreSalesHistory({fromDate,toDate}, now?) -> {fromDate,toDate,daysImported:number,productsImported:number,completedAt:string}`; `getStoreSalesHistory(input,now?) -> report`; `exportStoreSalesHistoryCsv({fromDate,toDate},now?) -> {csv:string,filename:string}`. Las fechas se validan como fechas reales, rango no invertido; lecturas máximas 366 días y sincronización máxima siete días. Los extremos de lectura se recortan a la jornada actual, y fechas totalmente futuras se rechazan. Si las tablas faltan, se informa del SQL pendiente, no se devuelve un histórico vacío. Error PAYMENT_REQUIRED se traduce a un aviso claro de límite de 31 días. No se contrata ningún servicio.

La página consulta primero el archivo local y sincroniza los últimos 30 días accesibles en bloques si la última importación es anterior a una hora o no existe. Usa una sola secuencia por montaje, progreso visible, sin polling, y permite actualización/recuperación manual en bloques mientras la pantalla permanece abierta. No es una tarea desatendida; datos anteriores a los 31 días solo podrán recuperarse si la cuenta los facilita. No se usa app_settings como almacén masivo ni se guardan datos personales de tickets.

## Dashboard mensual

`Home` incorpora `MonthlyCashDashboard` solo para administradores después de Acciones rápidas. Consulta `dashboard.monthlyCashComparison` con `adminProcedure`, mostrando Hostel y Tienda siempre. Alternar mes completo/mismo día reutiliza la respuesta. Cada tarjeta ordena por año descendente. `server/db.ts` lee cajas e histórico mensual en dos consultas acotadas; el helper de `shared/monthlyCashComparison.ts` calcula en céntimos y conserva null, sin prorrateos, migraciones ni llamadas a proveedores.

## Ventas de referencia en Bocatas

`PedidosBocatas` consulta `chefOrders.previousWeekSales` cuando existen vínculos. `BocatasWeeklySalesNote` presenta las unidades y fechas en 11 px. `server/bocatasWeeklySales.ts` consulta la semana civil anterior lunes-domingo, mediante jornadas 07:00–07:00. Su caché corta deduplica solicitudes y no conserva fallos. `shared/bocatasWeeklySales.ts` concentra fechas y agregación; no hay escrituras ni cambios de stock/pedido.

## Navegación y versión

«Pedidos e Inventario» está unificado. «Importaciones externas» mantiene ruta y servicios por compatibilidad, sin entrada de menú. Hostel usa acento cian y Tienda violeta; los porcentajes no dependen solo del color. `shared/appRelease.ts` identifica cada entrega.
