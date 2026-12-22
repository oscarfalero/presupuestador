# Revisar la interfaz de Presupuestador

Esta guía sirve para repetir la validación del [rediseño #104](https://github.com/oscarfalero/presupuestador/issues/104) sin usar datos de clientes. Las referencias de escritorio están en [Stitch](https://stitch.withgoogle.com/projects/11564292876756186151); el HTML de Stitch no forma parte de la aplicación.

## Qué cubre el sistema visual

- **Presupuestos** (`/`) y **Editor** (`/budgets/[id]`): listado, estados, resumen por capítulos, edición directa, desglose interno y exportación.
- **Cuenta**, **Preferencias**, **Acceso** y páginas inexistentes: misma tipografía y paleta. Incluye menús, campos, confirmaciones, deshacer y avisos de sincronización.
- **Agente**: lanzador y panel flotante sobre listado, editor y ajustes, cuando la cuenta tiene acceso. Cambiar de conversación o plegar el panel no interrumpe el seguimiento de un turno ya enviado.
- **Propuestas** no se migra: las rutas se retiraron en [#106](https://github.com/oscarfalero/presupuestador/pull/106) y su API en [#108](https://github.com/oscarfalero/presupuestador/pull/108). No volver a añadir enlaces a esas pantallas.

Para extender la interfaz, parte de `components/budget/BudgetTheme.module.css`: lienzo, paneles, texto, foco, bordes y estados semánticos tienen variantes clara y oscura. `app/stitch-fonts.ts` define Space Grotesk para jerarquía, Instrument Sans para interfaz y JetBrains Mono para códigos y cifras. Usa `ConfirmButton` para acciones que ya requieren confirmación y `BudgetFeedback.module.css` para avisos y recuperación. Los estados de precio, IVA y guardado necesitan texto además de color. La identidad usa **Presupuestador**, no el nombre ni el logotipo de ejemplo de Stitch.

El filtro de listado clasifica **importes**, no la preparación del documento: sin partidas, con cantidad o precio cero, o con IVA pendiente, el importe es provisional. La ausencia de presentación, condiciones o forma de pago se avisa por separado en el editor. El acumulado suma las cifras visibles, incluidas las provisionales, y declara su presencia.

## Cómo repetir la revisión

1. Ejecuta `pnpm lint`, `pnpm test` y `pnpm build`. Prueba primero sin credenciales de Supabase con el presupuesto de ejemplo o con uno ficticio.
2. En escritorio y móvil, cambia el tema, usa Tab y Escape y revisa el foco. En el listado prueba vacío, búsqueda sin coincidencias, filtros, apertura, duplicado, borrado y cancelación. En el editor cambia una cantidad, un precio y el IVA; añade y reordena partidas y capítulos, abre un desglose y elimina y deshaz una partida. Comprueba que se actualiza el resumen y que los cambios guardados sobreviven a la recarga.
3. En **Cuenta → Preferencias**, cambia el valor hora o las instrucciones, sal del campo y recarga. Verifica el valor y que se mantiene el idioma al navegar. Revisa **Acceso** con una contraseña incorrecta y otra válida en el stack autenticado.
4. Exporta el mismo presupuesto a PDF y Excel. Incluye antes un identificador ficticio diferente en la descripción pública, materiales, notas y fuente. Comprueba el archivo descargado: el texto público debe aparecer y el interno no debe estar ni en el contenido ni en los enlaces del documento.
5. Repite con un [Supabase local](supabase-operations.md#run-the-cloud-app-locally) y una [cuenta de prueba con guardado versionado](supabase-operations.md#cutover-checklist-for-68). Abre la misma URL en dos perfiles de navegador. Guarda en uno y comprueba la actualización del otro. Vuelve a probar mientras escribes en el segundo: debe conservar su borrador, mostrar el conflicto al confirmar y recuperar el borrador al recargar la misma pestaña. **Guardar edición como copia** debe dejar intacto el original. Interrumpe temporalmente un guardado y comprueba que al volver la conexión se conserva y se guarda el borrador. Cierra sesión y comprueba que el enlace directo vuelve a pedir acceso.
6. Con una [cuenta aislada habilitada para el Agente](assistant-pilot.md) y datos ficticios, envía un turno desde un presupuesto abierto. Cambia de conversación, pliega el panel y vuelve: el turno debe terminar sin perder su contexto. Comprueba que un cambio guardado por el Agente se refleja sin pisar un campo que estés editando. Verifica también borradores por conversación, adjuntos según permisos y errores. Una respuesta simulada verifica la interfaz y el contrato que consume el navegador, no la ejecución del proveedor.

## Evidencia de #104

| Comprobación | Resultado |
| --- | --- |
| Compilación, lint y pruebas | 274 pruebas en 33 archivos. |
| Navegador local | Listado, editor, Cuenta, Preferencias, Acceso y 404; escritorio y móvil, claro y oscuro. Pruebas de búsqueda, duplicado, confirmación y deshacer, edición directa, teclado y arrastre sobre un desglose abierto. Las parejas de color revisadas superan 4,5:1 para texto y 3:1 para bordes de campos. |
| Supabase local aislado | 17 comprobaciones SQL. Inicio de sesión válido e inválido, guardado versionado, actualización entre dos sesiones, campo activo respetado, conflicto recuperado tras recarga, copia sin sobrescribir, recuperación de un guardado interrumpido, persistencia de Preferencias entre sesiones y cierre de sesión. |
| PDF y Excel descargados | Texto público presente. Descripción de material, proveedor, URL y notas internas ausentes del PDF y de las hojas y relaciones del Excel. |
| Agente con respuestas simuladas | Contexto, borradores, permisos de adjuntos, estados, turnos concurrentes, seguimiento en segundo plano, aviso de guardado y navegación acotada al chat y ruta de origen. Un envío rechazado conserva el borrador y un turno aceptado tras perderse la respuesta se reconcilia sin reenviarlo. |
| Agente con proveedor real | OpenAI Agents API y Supabase local, con un presupuesto ficticio. El turno cambió la cantidad de «Pintar paredes» de 1 a 18 m² y guardó la versión 7. El editor conservó el borrador activo del nombre y mostró la nueva cantidad al salir de la edición sin guardar el borrador. Tras recargar, seguían visibles la cantidad y la confirmación del chat. |

### Capturas con datos ficticios

- Escritorio claro: [Listado](ui-acceptance/list-light.jpg), [Editor](ui-acceptance/editor-light.jpg), [Preferencias](ui-acceptance/preferences-light.jpg).
- Móvil oscuro: [Editor](ui-acceptance/editor-dark-mobile.jpg), [Cuenta](ui-acceptance/account-dark-mobile.jpg), [Acceso](ui-acceptance/login-dark-mobile.jpg).
- Agente: [panel de escritorio con una respuesta simulada](ui-acceptance/chat-desktop.jpg).
