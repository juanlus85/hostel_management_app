# Arquitectura de las mejoras del dashboard y navegación

La aplicación conserva React, TypeScript y los componentes existentes en el cliente, con consultas tRPC, Drizzle y MySQL en el servidor. Se mantiene el diseño y los permisos de los módulos operativos existentes.

## Comparativo mensual de cajas

`client/src/pages/Home.tsx` incorpora `MonthlyCashDashboard` únicamente para administradores, después de las acciones rápidas. El bloque consulta `dashboard.monthlyCashComparison`, protegido mediante `adminProcedure`, y muestra siempre Hostel y Tienda, independientemente de los filtros generales del dashboard. Las dos vistas de comparación reutilizan la misma respuesta: cambiar entre mes completo y hasta el mismo día no provoca nuevas lecturas. Cada tarjeta ordena sus filas por año descendente, con el año actual primero, sin modificar los datos de la consulta ni sus cálculos.

`server/db.ts` lee exclusivamente `cash_closings` y `historical_cash_data` mediante dos consultas acotadas al mismo mes y a seis años. Los negocios se resuelven mediante `businesses.code`, sin asumir IDs ni clasificar otros negocios como Tienda. No hay escrituras, migraciones ni consultas a Cloudbeds o Loyverse.

`shared/monthlyCashComparison.ts` concentra el corte de fecha Europe/Madrid, la separación por negocio, la exclusión de borradores y fechas futuras, la selección de una fuente mensual y los porcentajes. Los importes se suman en céntimos y la ausencia de datos se representa como `null`. El histórico mensual no se prorratea para crear datos diarios. Las pruebas de cálculo y de permisos/renderizado están en `server/monthlyCashComparison.test.ts` y `server/monthlyCashDashboard.test.ts`.

## Navegación y estilo

El sidebar de `DashboardLayout` reutiliza el menú unificado «Pedidos e Inventario». «Importaciones externas» ya no aparece en el menú, pero conserva ruta y servicios por compatibilidad. El catálogo mantiene sus acciones originales y añade filtros locales. El diseño usa los componentes existentes, tarjetas apiladas en móvil y dos columnas cuando hay espacio. Hostel conserva el acento cian y Tienda el violeta; los porcentajes utilizan texto con signo y color, sin depender solo del color. `shared/appRelease.ts` identifica la versión visible de cada entrega.
