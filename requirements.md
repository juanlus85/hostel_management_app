# Requisitos de la aplicación

## Estadísticas Tienda: archivo de ventas por producto

El menú de administrador incluye «Estadísticas Tienda», junto a Resumen Semanal, con una ruta propia `/estadisticas-tienda`. Permite consultar un día, una semana de lunes a domingo, un mes o un año, y ordenar los 50 productos más vendidos por importe o por cantidad. Muestra evolución temporal, unidades netas e importe final de las líneas después de descuentos y devoluciones, sin sumar pagos, impuestos ni total del ticket otra vez. Usa la cuenta Loyverse de Tienda independientemente del selector global de negocio. Las jornadas son de 07:00 a 07:00 Europe/Madrid, como en las cajas y pedidos bocatas.

Se almacenan permanentemente en MySQL los totales diarios de todos los productos y variantes, separados por tienda de origen; el límite de 50 solo afecta al ranking visible. Una segunda tabla registra qué jornadas se han leído completas, cuáles siguen siendo provisionales y cuándo se sincronizaron. Las reimportaciones sustituyen los totales del periodo de forma atómica, sin sumar duplicados ni eliminar datos de otras fechas. Una lectura incompleta o fallida no sobrescribe el archivo. Los días sin datos importados no se presentan como cero: se muestra cobertura y aviso de histórico incompleto. La jornada actual se identifica como provisional.

La API de la cuenta, comprobada el 27/12/2026, rechaza tickets de hace más de 31 días con PAYMENT_REQUIRED y solicita Unlimited Sales History. El archivo local permanece consultable después de ese plazo. No se contrata ningún plan ni se promete recuperar periodos que Loyverse no facilite. Al abrir la nueva pantalla se conservan los últimos 30 días accesibles mediante bloques de hasta siete jornadas, sin bloquear la consulta de lo ya archivado; se evita repetir la sincronización durante una hora. Hay actualización manual y recuperación de un periodo seleccionado en bloques, con progreso y errores visibles. El usuario debe mantener abierta la pantalla durante esa importación; no se instala una tarea programada ni se promete guardar datos mientras nadie abra la aplicación. Una interrupción conserva los bloques ya guardados.

La exportación CSV contiene todos los registros diarios del periodo consultado, no solo el top 50, con fecha, tienda de origen, identificadores, nombre, SKU, unidades e importe. Las tablas son consultables y exportables directamente desde MySQL. Se proporciona SQL idempotente que crea únicamente las nuevas tablas para el VPS. La mejora no modifica inventario, pedidos, cajas, facturas ni Cloudbeds. Todos los endpoints se protegen para administradores y el diseño se adapta a móvil.

## Dashboard de administración: comparativo mensual de cajas

El dashboard del administrador muestra el acumulado del mes actual hasta hoy (Europe/Madrid), separado para Hostel y Tienda, aunque el selector global esté en un único negocio. Es independiente del filtro de periodo del resto de indicadores. Suma las Z de cajas cerradas registradas, sin borradores, fechas futuras, otros ingresos ni la X provisional.

Para cada negocio muestra gráfico, importes y porcentajes frente al mismo mes de los cinco años anteriores, con el año en curso primero y los anteriores de más reciente a más antiguo. «Mes completo» distingue los históricos completos del actual parcial; «Hasta el mismo día» usa solo el desglose diario disponible o un mes ya completo, sin prorratear. Los ausentes son «Sin datos», no cero; no se calcula porcentaje con base cero ni se suman entre sí histórico mensual y cierres diarios. Solo administradores, responsive y sin consultas nuevas a Cloudbeds o Loyverse para esos cálculos.

Debajo del importe actual de Hostel aparece en pequeño «Estimación reservas del mes», obtenida del informe oficial On-the-books de Cloudbeds para el mes actual de Sevilla. Incluye ingresos previstos por reservas ya existentes aunque no estén cobradas, y no se suma a las cajas ni modifica comparativos, porcentajes o Tienda. Se identifica como previsión de alojamiento sin impuestos ni tasas, conforme al informe oficial. La lectura es independiente para no bloquear las cajas; carga al abrir, con caché corta y sin consultas periódicas. Un fallo o ausencia de permisos se muestra como «Estimación no disponible», nunca como cero; un cero explícito de Cloudbeds es válido. Reutiliza las variables Cloudbeds existentes y no requiere SQL nuevo.

El dashboard muestra «Turnos de hoy» después de Acciones rápidas, con empleado, horario y estado de los turnos guardados para el día civil actual de Sevilla (Europe/Madrid). Es independiente del filtro financiero y del selector de negocio, porque los turnos existentes no tienen negocio asignado. Reutiliza los permisos de Turnos, permite abrir su planificación y distingue carga, error y ausencia de turnos. En móvil las filas se apilan sin desplazamiento horizontal. No modifica ni crea turnos y no requiere SQL nuevo.

## Pedidos e Inventario

El único menú «Pedidos e Inventario» incluye Inventario, Faltantes, Pedidos Generales, Bocatas, Artículos Costco y Pedidos Costco. Faltantes conserva datos, acciones y ruta anterior. El catálogo permite buscar por nombre, categoría, REF o handle, filtrar categoría y stock, ordenar y limpiar filtros; conserva exportación CSV y todas las acciones existentes. Se adapta a móvil.

Pedidos Bocatas muestra en pequeño bajo cada nombre las unidades netas vendidas de lunes a domingo de la semana civil anterior, incluidas ventas del fin de semana, usando el artículo/variante vinculados a Loyverse y jornadas 07:00–07:00. El periodo no depende de la fecha del pedido. Indica fechas, descuenta devoluciones y excluye anulados; sin vínculo se indica «Sin vincular», y los errores no se convierten en cero. No modifica stock, cantidades, guardado ni copia. Consulta conjunta con caché corta, sin consultas periódicas.

## Cloudbeds y Loyverse

«Importaciones externas» no aparece en el menú principal, pero conserva ruta, credenciales, datos y servicios. Cajas, disponibilidad del hostel, dashboard y sincronización de stock mantienen sus integraciones existentes. La nueva gestión de mensajes no altera el calendario, el orden físico de las habitaciones, los precios ni las asignaciones de reservas Cloudbeds.

## Mensajes y check-in de las reservas

Desde la pestaña de check-in y mensajería de cada reserva habrá un único compositor, en lugar de botones separados por modalidad y canal. Recepción seleccionará español o inglés, finalidad y canal; después generará un borrador editable para enviar por correo, preparar WhatsApp o copiar. Abrir WhatsApp solo cuenta como borrador preparado, no como mensaje enviado. La redacción de cada modalidad será la misma por ambos canales y seguirá siendo personalizable desde Configuración. Se conservará la compatibilidad de los enlaces y servicios anteriores.

Una vez generado el borrador, habrá un botón rápido «Copiar texto» junto al encabezado, disponible también con Email y WhatsApp seleccionados. Copiar usa el texto editado actual, no cambia el canal ni crea otro enlace y no registra un envío.

Se distinguen cuatro modalidades: pre-check-in anticipado para agilizar la llegada; check-in online con códigos automáticos al completar todos los huéspedes, destinado a llegadas con recepción cerrada; check-in online sin códigos, que recepción facilitará manualmente después; y mensaje directo con códigos sin formulario. El modo manual no se presenta como pre-check-in. En el anticipado no se revela habitación, planta ni códigos al huésped, aunque la habitación real se conserva en su registro interno. Se mantiene el aviso sobre presentar el documento físico original y los indicadores diferenciados de invitación enviada y registro completado.

Recepción podrá exigir un pago previo e indicar el importe pendiente para las invitaciones con formulario. El mensaje enviará un enlace estable a la aplicación: primero el huésped paga en la página alojada de SumUp, después completa el formulario y, únicamente si se seleccionó entrega automática, recibe los códigos. No se facilitarán códigos ni se permitirá completar el registro antes de verificar el pago en el servidor. Un regreso desde SumUp o un aviso de webhook no prueban por sí solos que se haya pagado. No se almacenarán datos de tarjeta.

El usuario ha elegido que un pago confirmado por SumUp se registre automáticamente también en la reserva de Cloudbeds. Se utilizará el método de pago SumUp real configurado en Cloudbeds y una referencia estable de la transacción, sin sustituirlo silenciosamente por otro método. El pago y su sincronización tendrán estados independientes: una caída de Cloudbeds no anula un pago válido ni solicita otro cobro. Se prevendrán registros duplicados; cuando no sea posible determinar si una petición de Cloudbeds llegó a registrarse, se comprobarán los movimientos antes de cualquier reintento y se mostrará la necesidad de revisión si persiste la incertidumbre. La interfaz ya no muestra «Reserva ficticia: permitir registrar pago de prueba en Cloudbeds» ni su explicación. Los nuevos borradores no autorizan el registro de pagos sandbox en Cloudbeds; los flujos anteriores mantienen su política almacenada. Los cobros reales conservan la contabilización automática elegida.

La integración requiere credenciales de SumUp, configuración del método Cloudbeds, URL pública accesible y nuevas tablas aditivas. Las pruebas automatizadas usarán servicios externos simulados y MySQL aislado, nunca datos de producción. El usuario ha elegido configurar también la cuenta real para realizar sus propias pruebas de pago: debe usar su clave y código de comercio reales. Si SumUp omite el campo opcional sandbox, solo se permite continuar mediante la configuración explícita `SUMUP_ENVIRONMENT=production`; un sandbox confirmado nunca se transforma en producción. Esto no autoriza al agente a realizar cobros reales durante la validación. Cualquier prueba Cloudbeds del agente necesita una reserva ficticia concreta. Las credenciales no se guardarán en código ni en GitHub. El despliegue al VPS sigue requiriendo una petición explícita; la subida a GitHub se realiza para cada nueva versión según la autorización permanente del usuario.

En el VPS se configurará `PUBLIC_APP_URL` con la URL HTTPS pública de la aplicación. Si no se puede confirmar el resultado de un envío SMTP, se informará a recepción y no se repetirá automáticamente; deberá comprobar el envío antes de reenviar. Un fallo de sincronización Cloudbeds conserva el pago confirmado y su estado pendiente de recuperación.

## Identificación de versión

La interfaz mantiene la versión y fecha/hora de preparación de cada entrega.

La aplicación utiliza el logo oficial de The Spot Central Hostel como favicon, servido desde archivos locales para no depender de una web externa. Este cambio no modifica el menú, las reservas, los precios ni la mensajería y no requiere SQL nuevo.

## Guardado y subida de versiones

Cada nueva versión terminada se guarda en Manus y se sube también a `juanlus85/hostel_management_app` en GitHub, sin solicitar una nueva autorización para esa subida. Se conserva la historia existente y no se hace force-push. Manus continúa como repositorio canónico y GitHub como copia separada. Esta autorización no habilita publicar la web ni desplegar al VPS automáticamente.
