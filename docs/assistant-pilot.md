# Piloto web: presupuestos por conversación

## Experiencia

**Asistente** abre un panel flotante que se puede plegar sin bloquear el listado ni el editor. Solo hay conversación, un campo de texto y el botón de envío. No hay menú de tareas, selector de presupuesto o modelo, ni formularios de IA. El presupuesto abierto aporta el contexto; desde el listado se puede crear uno nuevo. El agente pregunta si el pedido no es claro. Cuando el cambio está claro, lo guarda en el presupuesto oficial, el editor se actualiza y el chat informa la versión. No hay aprobación de rutina. Un precio, cantidad o IVA pendiente produce un total provisional, no un número definitivo. El editor manual sigue disponible.

Para deshacer una partida, pide «Deja [partida] como estaba antes». Por defecto se busca su último estado diferente dentro de las 100 escrituras disponibles más recientes. También se puede pedir una versión anterior concreta. Se recupera el contenido de esa partida, conservando su ubicación actual y las demás partidas. Restaurar crea una versión nueva; no modifica el historial. No se recuperan partidas borradas desde el chat. Si alguien guardó sobre la misma versión durante la operación, el asistente no sobrescribe: avisa y espera un pedido nuevo.

La pantalla de propuestas de #70 queda como flujo histórico, no como paso del chat. No es necesario borrar propuestas existentes ni su migración.

## En qué orden lo entregamos

1. **Primer corte web (#8 / #71):** panel de texto, contexto del presupuesto abierto, escritura directa con recibo, recuperación de una partida y prueba local. Las escrituras del editor y del agente comparten el historial de versiones. El agente solo pasa cambios validados al servicio versionado: no tiene credenciales ni acceso directo a tablas.
2. **Puerta del piloto real (#71):** historial de conversaciones durable y privado, búsqueda/desambiguación entre presupuestos, límites durables por cuenta, métricas agregadas y validación del proveedor y del tratamiento de datos. El límite de esta implementación es por proceso y no sirve como cuota de producción. La conversación se conserva en memoria al plegar el panel, separada por cuenta, usuario y contexto. Una recarga reinicia la conversación, no el historial de cambios del presupuesto.
3. **Después del texto:** adjuntos (#72), Telegram (#73–74) y WhatsApp (#75–76).

## Probar la interfaz local

Con Supabase local, las migraciones aplicadas hasta `0008` y una cuenta ficticia ya migrada a presupuestos versionados, inicia Next con `BUDGET_ASSISTANT_PREVIEW=1`. El modo demo está disponible solo en desarrollo con Supabase en loopback. No llama a un modelo: interpreta unas pocas frases y guarda cambios reales en los presupuestos ficticios usando los mismos permisos y versiones del piloto. Desde un presupuesto que contiene la partida **Pintar paredes**, prueba «Cambia Pintar paredes a 18 m²» y «Deja Pintar paredes como estaba antes». Desde el listado, prueba «Crea un presupuesto llamado Prueba».

Para ensayar el adaptador con datos ficticios, define en servidor `BUDGET_ASSISTANT_ACCOUNTS` (UUID de cuentas permitidas, separados por comas), `BUDGET_ASSISTANT_MODEL` (modelo de OpenAI compatible con JSON mode en Responses) y `OPENAI_API_KEY`. No uses el prefijo `NEXT_PUBLIC_`. El adaptador envía el mensaje, hasta ocho turnos recientes y, al editar, una proyección acotada del presupuesto autorizado (sin cliente, dirección, desglose privado ni notas). Solicita al proveedor que no almacene la respuesta (`store: false`); eso no sustituye revisar su política de retención. Las revisiones privadas se leen en servidor y nunca se envían completas al proveedor.

## Coste y retención

No se crea una tabla adicional de copias: se reutilizan `document_before` y `document_after` de la auditoría. Cada cambio, manual o del agente, sigue generando un recibo de escritura con ambos documentos: cuantos más cambios, más almacenamiento. Antes del piloto real, mide el tamaño y ritmo de la auditoría con uso representativo, decide una política de retención y define hasta dónde se garantiza la recuperación. No apliques esta migración al entorno de producción sin pasar el [runbook de Supabase](supabase-operations.md).
