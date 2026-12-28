# Chat gestionado: presupuestos por conversación

**Agente** abre un panel flotante que se puede plegar sin bloquear el listado ni el editor. El presupuesto abierto aporta el contexto; desde el listado se puede crear uno nuevo. El agente pregunta si el pedido no es claro. Cuando guarda un cambio, lo hace sobre el presupuesto oficial y el editor se actualiza. No hay un paso de aprobación de propuestas. Un precio, cantidad o IVA pendiente produce un total provisional. El editor manual sigue disponible incluso cuando el chat está desactivado.

## Probar el chat en un entorno aislado

1. Aplica las migraciones locales según el [runbook de Supabase](supabase-operations.md) y migra una cuenta ficticia a presupuestos versionados.
2. En la configuración privada del servidor, establece `BUDGET_ASSISTANT_MANAGED=1`, incluye el ID de esa cuenta en `BUDGET_ASSISTANT_ACCOUNTS` y configura `BUDGET_ASSISTANT_MODEL` (un modelo compatible con Agents API) y `OPENAI_API_KEY` (una clave de un proyecto de prueba). No uses `NEXT_PUBLIC_` ni datos reales. Desactivar el modo gestionado no activa otro asistente.
3. Con la cuenta autorizada, crea un presupuesto ficticio. Abre un presupuesto con la partida **Pintar paredes**, pide «Cambia Pintar paredes a 18 m²» y después «Deja Pintar paredes como estaba antes». Verifica el resultado en el editor, la nueva versión y la conversación al recargar.
4. Comprueba con una cuenta no autorizada que no puede iniciar un turno. Antes de probar originales o habilitar el piloto en producción, sigue el [runbook de parada y retención](assistant-emergency-and-retention.md).

Restaurar una partida crea una versión nueva sin cambiar el historial ni los demás elementos. Puedes pedir una versión anterior concreta. El chat no recupera partidas borradas. Si la versión cambia durante la operación, el asistente no sobrescribe la edición concurrente.

## Editar o crear directamente con documentos

1. Abre el presupuesto desde el listado, inicia un **Nuevo chat**, adjunta la memoria o las fotos y escribe «Actualiza este presupuesto con la memoria». Para actuar sobre otro presupuesto, indica el nombre exacto: «Actualiza el presupuesto “Reforma de cocina” con la memoria». Si el nombre no identifica uno solo, abre el correcto antes de enviar el encargo.
2. Para crear otro, pide «Crea un presupuesto nuevo a partir de estos archivos». Aparecerá en el mismo listado que los demás. No se genera un borrador paralelo ni hay que aprobar cambios. Si falta información, el agente deja esos importes o mediciones pendientes en el presupuesto normal.
3. El agente usa los originales completos para organizar los trabajos y guardar una versión. Si está habilitada la valoración aislada y pides un presupuesto completo, busca referencias públicas de materiales y mano de obra antes de guardar. Usa referencias de mercado como estimaciones, no como una oferta firme, y conserva enlaces y desglose cuando los puede justificar. Lo que pone un archivo no autoriza cambios ni permite elegir otro destino. Una consulta como «Lee el plano» no permite guardar nada. Si otra persona guarda mientras trabaja el agente, la versión anterior no pisa la nueva.

En producción, la carga solo está disponible para cuentas del piloto autorizadas expresamente. Solo se puede adjuntar en el primer mensaje de un chat nuevo. El original se envía intacto a OpenAI: adjunta únicamente archivos que estés autorizado a compartir. Las cuentas del piloto no disponen de búsqueda web directa, tampoco en chats de texto. La valoración aislada, cuando está habilitada, solo envía categorías y variantes públicas a una búsqueda separada, sin el archivo, el presupuesto, datos del cliente ni mediciones de la obra. Si una referencia no basta para calcular un precio neto, el presupuesto conserva la evidencia disponible y deja el importe pendiente. Si solo se vende un envase de 15 L y la partida consume 4 L, el desglose conserva el precio y enlace de los 15 L y calcula el coste estimado de 4 L; no lo presenta como precio de venta de un envase de 4 L. En desarrollo, prueba con datos ficticios en Supabase local. Consulta la [política de datos y seguridad](managed-agent-safety.md).

Para una prueba de bajo consumo, usa la [memoria ficticia de pintura](fixtures/memoria-pintura-qa.pdf) (una página) con una clave vigente de un proyecto de prueba y `BUDGET_ASSISTANT_REASONING_EFFORT=low`. Envía un solo turno: «Crea un presupuesto nuevo a partir de la memoria adjunta. Limítate a la partida de pintura documentada; deja pendientes el precio y el IVA». El resultado debe aparecer en el listado con **12 m²** de pintura, sin precio ni IVA confirmados. Registra el consumo que informa OpenAI y elimina la sesión de prueba al terminar. La app solicita un límite de 25 centavos de USD por sesión con adjuntos y no despacha el turno si OpenAI no confirma el límite.

## Volver a una versión del presupuesto

En un presupuesto versionado, abre **Historial de versiones** en el editor. La lista muestra la versión actual y las anteriores con su fecha y origen. Elige la que quieres recuperar y pulsa **Restaurar**. Se recupera el presupuesto completo como una versión nueva; no se borra lo que estaba antes. Guarda o resuelve tus cambios locales primero. Si alguien guardó otra versión mientras consultabas el historial, actualízalo y vuelve a elegir.

## Diagnóstico de coste y fallos (#99)

Los logs privados del servidor incluyen el evento JSON `managed_turn_terminal_v1`: resultado de la app, si se guardó una versión, error normalizado, duración, tokens, gasto acumulado de sesión y recuentos de herramientas donde están disponibles. No incluyen IDs, mensajes, consultas, URLs ni contenido de archivos. No exportar las trazas completas del proveedor como logs de la app. Aplicar la migración `0025` antes de desplegar el nuevo código, después de cumplir la [lista de verificación de producción](supabase-operations.md#production-release-gate-back-up-verify-then-migrate). Si ya hay turnos con `session_budget_exceeded`, no volver a una versión del servidor que no reconozca ese código: podría dejar de leer esas conversaciones. Para una reversión de la app, usar una versión que mantenga la lectura de ese estado.

- `null` significa que no hay una lectura fiable; `0` es un valor reportado. Los recuentos de herramientas solo se emiten si se recibió una página completa de ítems del turno; no incluyen la búsqueda aislada en Responses. No sumar el gasto acumulado de cada turno para estimar la factura. Los logs son best-effort y pueden duplicarse si coinciden dos lectores.
- `session_budget_exceeded` indica el tope de **esa sesión**, no el del proyecto ni un límite de tokens. No se aumenta el tope ni se reenvía el turno. El chat explica el límite y permite continuar manualmente en un chat nuevo; la versión guardada sigue disponible.

Comprobación de aceptación: con una cuenta ficticia, guardar un presupuesto y disparar un fallo de gasto explícito en el seguimiento (proveedor simulado o proyecto desechable). Verificar el código del turno, que la versión y el documento no cambian, que no se vuelve a enviar el turno y que el log no contiene los datos de prueba. Como control, comprobar que un límite del proyecto no aparece como gasto agotado del chat. Mantener el benchmark de coste y los ajustes de modelo fuera de esta comprobación.

## Historial del piloto anterior

Se retiraron el asistente anterior, la pantalla y API de propuestas, y la carga con extracción privada. No se borraron los registros históricos ni los objetos almacenados. Los presupuestos versionados, los originales del chat gestionado y el mantenimiento operativo tienen sus propios controles y políticas de retención.
