# Piloto web: presupuestos por conversación

## Experiencia

**Asistente** abre un panel flotante que se puede plegar sin bloquear el listado ni el editor. Solo hay conversación, un campo de texto y el botón de envío. No hay menú de tareas, selector de presupuesto o modelo, ni formularios de IA. El presupuesto abierto aporta el contexto; desde el listado se puede crear uno nuevo. El agente pregunta si el pedido no es claro. Cuando el cambio está claro, lo guarda en el presupuesto oficial, el editor se actualiza y el chat informa la versión. No hay aprobación de rutina. Un precio, cantidad o IVA pendiente produce un total provisional, no un número definitivo. El editor manual sigue disponible.

Para deshacer una partida, pide «Deja [partida] como estaba antes». Por defecto se busca su último estado diferente dentro de las 100 escrituras disponibles más recientes. También se puede pedir una versión anterior concreta. Se recupera el contenido de esa partida, conservando su ubicación actual y las demás partidas. Restaurar crea una versión nueva; no modifica el historial. No se recuperan partidas borradas desde el chat. Si alguien guardó sobre la misma versión durante la operación, el asistente no sobrescribe: avisa y espera un pedido nuevo.

La pantalla de propuestas de #70 queda como flujo histórico, no como paso del chat. No es necesario borrar propuestas existentes ni su migración.

## En qué orden lo entregamos

1. **Primer corte web (#8 / #71):** panel de texto, contexto del presupuesto abierto, escritura directa con recibo, recuperación de una partida y prueba local. Las escrituras del editor y del agente comparten el historial de versiones. El agente solo pasa cambios validados al servicio versionado: no tiene credenciales ni acceso directo a tablas.
2. **Segundo corte (#71):** conversación privada persistente por cuenta, usuario y presupuesto abierto (o listado). El chat muestra hasta 20 turnos completados después de recargar; el modelo recibe como contexto los últimos cuatro turnos del servidor, no historial enviado por el navegador. El límite compartido de seis peticiones por cuenta y minuto se aplica en Postgres, independientemente de cuántas instancias web haya. Los reintentos de un turno completado reutilizan su respuesta sin gastar otra llamada. Quedan la búsqueda entre presupuestos, la navegación global (#80) y la validación del proveedor y del tratamiento de datos antes del piloto real.
3. **Canales:** adjuntos (#72), Telegram (#73–74) y WhatsApp (#75–76). Al conectar un modelo con soporte nativo de PDF/XLSX, preferir pasarle el original privado sin exigir extracción previa; mantener la extracción como alternativa y la política de lectura sin escrituras. Ver [#82](https://github.com/oscarfalero/presupuestador/issues/82).

## Probar la interfaz local

Con Supabase local, las migraciones del piloto aplicadas hasta `0010` y una cuenta ficticia ya migrada a presupuestos versionados, inicia Next con `BUDGET_ASSISTANT_PREVIEW=1`. El modo demo está disponible solo en desarrollo con Supabase en loopback. No llama a un modelo: interpreta unas pocas frases y guarda cambios reales en los presupuestos ficticios usando los mismos permisos y versiones del piloto. Desde un presupuesto que contiene la partida **Pintar paredes**, prueba «Cambia Pintar paredes a 18 m²» y «Deja Pintar paredes como estaba antes». Desde el listado, prueba «Crea un presupuesto llamado Prueba».

Para ensayar el adaptador con datos ficticios, define en servidor `BUDGET_ASSISTANT_ACCOUNTS` (UUID de cuentas permitidas, separados por comas), `BUDGET_ASSISTANT_MODEL` (modelo de OpenAI compatible con JSON mode en Responses) y `OPENAI_API_KEY`. No uses el prefijo `NEXT_PUBLIC_`. El adaptador envía el mensaje, hasta ocho mensajes recientes del historial autorizado (cuatro pares) y, al editar, una proyección acotada del presupuesto autorizado (sin cliente, dirección, desglose privado ni notas). Solicita al proveedor que no almacene la respuesta (`store: false`); eso no sustituye revisar su política de retención. Las revisiones privadas se leen en servidor y nunca se envían completas al proveedor.

Para validar con un proveedor real, deja `BUDGET_ASSISTANT_PREVIEW` y `BUDGET_ASSISTANT_ATTACHMENTS` desactivados y habilita solo cuentas ficticias de Supabase local. Tras configurar un modelo y una clave de un proyecto de prueba, comprueba: creación con datos incompletos, aclaración sin escritura, edición de una partida y recuperación de su estado anterior, historial tras recargar, y denegación para una cuenta no invitada. Comprueba los documentos y versiones guardados, no solo el mensaje del chat. No pases claves por el chat, no las registres en Git y no uses presupuestos reales para este ensayo.

## Privacidad, retención y consumo

Los turnos completados guardan el mensaje y la respuesta privada durante 30 días, incluidas las respuestas sobre adjuntos. Estos turnos son de solo lectura y nunca forman parte del contexto de edición. Su retención es independiente de la del archivo original. Los turnos fallidos o pendientes guardan un resumen criptográfico de la solicitud para identificar reintentos, no el prompt. Los contadores agregados conservan admisiones, respuestas, fallos y latencia acumulada, no contenido. Programa `public.purge_expired_assistant_turns()` como mantenimiento autorizado por lotes de hasta 500 filas antes de habilitar datos reales; el vencimiento excluye filas de las lecturas, pero el borrado físico requiere esa tarea. El historial de versiones de los presupuestos tiene su propia retención.

## Coste y retención de versiones

No se crea una tabla adicional de copias: se reutilizan `document_before` y `document_after` de la auditoría. Cada cambio, manual o del agente, sigue generando un recibo de escritura con ambos documentos: cuantos más cambios, más almacenamiento. Antes del piloto real, mide el tamaño y ritmo de la auditoría con uso representativo, decide una política de retención y define hasta dónde se garantiza la recuperación. No apliques esta migración al entorno de producción sin pasar el [runbook de Supabase](supabase-operations.md).
