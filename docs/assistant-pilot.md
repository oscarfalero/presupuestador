# Chat gestionado: presupuestos por conversación

**Agente** abre un panel flotante que se puede plegar sin bloquear el listado ni el editor. El presupuesto abierto aporta el contexto; desde el listado se puede crear uno nuevo. El agente pregunta si el pedido no es claro. Cuando guarda un cambio, lo hace sobre el presupuesto oficial y el editor se actualiza. No hay un paso de aprobación de propuestas. Un precio, cantidad o IVA pendiente produce un total provisional. El editor manual sigue disponible incluso cuando el chat está desactivado.

## Probar el chat en un entorno aislado

1. Aplica las migraciones locales según el [runbook de Supabase](supabase-operations.md) y migra una cuenta ficticia a presupuestos versionados.
2. En la configuración privada del servidor, establece `BUDGET_ASSISTANT_MANAGED=1`, incluye el ID de esa cuenta en `BUDGET_ASSISTANT_ACCOUNTS` y configura `BUDGET_ASSISTANT_MODEL` (un modelo compatible con Agents API) y `OPENAI_API_KEY` (una clave de un proyecto de prueba). No uses `NEXT_PUBLIC_` ni datos reales. Desactivar el modo gestionado no activa otro asistente.
3. Con la cuenta autorizada, crea un presupuesto ficticio. Abre un presupuesto con la partida **Pintar paredes**, pide «Cambia Pintar paredes a 18 m²» y después «Deja Pintar paredes como estaba antes». Verifica el resultado en el editor, la nueva versión y la conversación al recargar.
4. Comprueba con una cuenta no autorizada que no puede iniciar un turno. Antes de probar originales o habilitar el piloto en producción, sigue el [runbook de parada y retención](assistant-emergency-and-retention.md).

Restaurar una partida crea una versión nueva sin cambiar el historial ni los demás elementos. Puedes pedir una versión anterior concreta. El chat no recupera partidas borradas. Si la versión cambia durante la operación, el asistente no sobrescribe la edición concurrente.

## Originales y búsqueda pública

La carga de originales está deshabilitada en entornos alojados. En desarrollo, una cuenta ficticia autorizada puede adjuntar una memoria y fotos en un chat nuevo y pedir un presupuesto. Los archivos llegan intactos a OpenAI. El agente prepara capítulos y partidas, y deja pendientes los importes o las mediciones no justificados. Pulsa **Revisar borrador** para modificarlo en el editor habitual y **Guardar presupuesto** cuando quieras incorporarlo a tu lista. El chat no puede buscar en la web, abrir presupuestos existentes ni guardar por ti. No uses documentos de clientes. Consulta la [política de datos y seguridad](managed-agent-safety.md).

## Historial del piloto anterior

Se retiraron el asistente anterior, la pantalla y API de propuestas, y la carga con extracción privada. No se borraron los registros históricos ni los objetos almacenados. Los presupuestos versionados, los originales del chat gestionado y el mantenimiento operativo tienen sus propios controles y políticas de retención.
