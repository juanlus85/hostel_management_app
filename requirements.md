# Navegación: Pedidos, Inventario e integraciones

## Dashboard de administración: comparativo mensual de cajas

El dashboard del administrador muestra el acumulado del mes actual hasta la fecha de hoy (Europe/Madrid), separado para Hostel y Tienda, aunque el selector global esté en un único negocio. La sección se carga al abrir el dashboard y es independiente del filtro de periodo del resto de indicadores. Se suman las Z de cajas cerradas registradas: no se incluyen borradores, fechas futuras, otros ingresos ni la X provisional del día.

Para cada negocio se muestra un gráfico y una tabla del mismo mes de los cinco años anteriores, con los importes y el porcentaje de incremento o decremento del acumulado actual frente a cada año. En ambas vistas, el año en curso aparece primero, arriba del todo, seguido de los cinco años anteriores del más reciente al más antiguo. La vista de mes completo identifica claramente los meses históricos completos y el acumulado actual parcial. La comparación «Hasta el mismo día» usa únicamente el desglose diario disponible o un mes ya completo; no estima acumulados diarios a partir de un total mensual. Se advierte de la diferencia de periodos al comparar el acumulado actual con un mes histórico completo. Los datos ausentes se muestran como «Sin datos», no como cero, y no se calcula porcentaje con una base cero. El histórico mensual y los cierres diarios no se suman entre sí para evitar duplicidades.

La sección solo está disponible para administradores, se adapta a móvil y no modifica las cajas ni llama a Cloudbeds o Loyverse para calcular los históricos.

## Pedidos e Inventario

El menú principal presenta un único acceso llamado «Pedidos e Inventario», en lugar de los accesos separados anteriores. Incluye las pestañas Inventario, Faltantes, Pedidos Generales, Bocatas, Artículos Costco y Pedidos Costco. La gestión existente de Faltantes se reutiliza sin alterar sus datos o acciones, y su ruta anterior se conserva por compatibilidad.

El catálogo de Inventario permite combinar búsqueda por nombre, categoría, REF o handle, selección de categoría y filtros con stock/sin stock. Permite ordenar por categoría y nombre, nombre o stock descendente y limpiar los filtros. La exportación CSV completa y las acciones de sincronización, alta, edición e importación se mantienen. La navegación, los filtros y las acciones deben adaptarse a móvil, sin desbordamiento horizontal de la página.

En Pedidos Bocatas, debajo del nombre de cada artículo de Bocatas, Tostas y Bocapizzas, se muestra en pequeño el número de unidades netas vendidas de lunes a domingo de la semana civil anterior en Europe/Madrid, incluyendo las ventas del fin de semana. El periodo se calcula al abrir la pantalla y no depende de la fecha del pedido; se respetan las jornadas de Loyverse de 07:00 a 07:00. Se usa el artículo y la variante vinculados al inventario, sin emparejar solo por nombre. Se indican las fechas, se descuentan devoluciones y se excluyen tickets cancelados. Sin vínculo se indica que hay que vincular el artículo; una consulta fallida o incompleta nunca se muestra como cero. Es un dato informativo que no modifica stock, cantidades, guardado ni copia del pedido. La lectura se realiza para todos los artículos a la vez, con caché corta y sin consultas periódicas.

## Cloudbeds y Loyverse

«Importaciones externas» no aparece como entrada en el menú principal. El cambio afecta solo a la navegación: se conservan la ruta antigua, la configuración, las credenciales, los datos y los servicios existentes. Las lecturas de Cloudbeds y Loyverse utilizadas desde Cajas, el dashboard, la disponibilidad del hostel y la sincronización de stock siguen sin modificaciones.

## Identificación de versión

Se mantiene la indicación visible de versión y fecha/hora de preparación de cada entrega en la interfaz.
