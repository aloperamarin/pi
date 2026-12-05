 Plan para la extensión modes

 Decisiones confirmadas

 - Modos disponibles: auto, manual y edit.
 - Modo inicial: manual.
 - Al iniciar una nueva sesión, vuelve a manual.
 - No se persiste la selección entre sesiones.
 - Tecla para cambiar: Ctrl+Shift+M.
 - Orden de cambio:

 ```text
   manual → edit → auto → manual
 ```

 - El modo activo se mostrará en el borde inferior de la caja de texto.
 - Se controlarán:
     - bash
     - edit
     - write
     - llamadas anidadas realizadas mediante codemode u otras extensiones.
 - powershell queda fuera del alcance.
 - Las herramientas de lectura (read, grep, find, ls) siempre se ejecutan sin confirmación.
 - La extensión modes reemplazará funcionalmente a permission-gate.
 - Las acciones rechazadas devolverán un resultado bloqueado claro al agente, sin lanzar una excepción ni cerrar la sesión.

 Comportamiento de los modos

 ┌──────────────────────┬──────────────┬──────────────┬──────────────┐
 │ Herramienta          │ auto         │ manual       │ edit         │
 ├──────────────────────┼──────────────┼──────────────┼──────────────┤
 │ read, grep, find, ls │ Automático   │ Automático   │ Automático   │
 ├──────────────────────┼──────────────┼──────────────┼──────────────┤
 │ edit, write          │ Automático   │ Confirmación │ Automático   │
 ├──────────────────────┼──────────────┼──────────────┼──────────────┤
 │ Bash normal          │ Automático   │ Confirmación │ Confirmación │
 ├──────────────────────┼──────────────┼──────────────┼──────────────┤
 │ Bash peligroso       │ Confirmación │ Confirmación │ Confirmación │
 └──────────────────────┴──────────────┴──────────────┴──────────────┘

 En modo auto, un comando Bash solo se ejecuta automáticamente si no se considera peligroso.

 Niveles de advertencia Bash

 ### Advertencia amarilla

 Para comandos con riesgo controlable, como:

 - Acceso a red.
 - Instalación o actualización de paquetes.
 - Borrados simples.
 - Sobrescrituras.
 - Operaciones Git recuperables.
 - Cambios de estado del proyecto.

 ### Advertencia roja

 Para comandos con riesgo alto, como:

 - rm -rf
 - sudo
 - git reset --hard
 - git clean -fd
 - Cambios peligrosos de permisos.
 - Comandos encadenados con potencial destructivo.
 - Operaciones que pueden eliminar o modificar gran cantidad de datos.

 La advertencia mostrará:

 - Nivel de riesgo mediante color amarillo o rojo.
 - Comando completo.
 - Explicación de sus posibles consecuencias.
 - Opción para permitirlo una sola vez.
 - Opción para cancelarlo.

 Si Pi se ejecuta sin interfaz de usuario, cualquier acción que requiera confirmación se bloqueará con un resultado controlado.

 Implementación

 ### 1. Crear la extensión

 Añadir:

 ```text
   packages/coding-agent/examples/extensions/modes.ts
 ```

 La extensión tendrá:

 - Estado local del modo actual.
 - Valor inicial manual.
 - Función para cambiar al siguiente modo.
 - Función para actualizar la etiqueta visual.
 - Registro de la combinación Ctrl+Shift+M.
 - Suscripción al evento tool_call.

 No se modificarán las herramientas principales de Pi.

 ### 2. Control de permisos

 Usar:

 ```ts
   pi.on("tool_call", async (event, ctx) => {
      // Evaluar el modo y decidir si se permite o se solicita confirmación.
   });
 ```

 La API de Pi ya hace pasar las llamadas anidadas por el mismo flujo de validación y eventos. Por ello, la extensión también podrá controlar
 llamadas como:

 ```text
   Agente → codemode → bash
 ```

 Se utilizará event.parentToolCallId únicamente para identificar o mostrar que una llamada proviene de otra herramienta.

 Las llamadas directas del usuario mediante !comando no se bloquearán, porque son acciones escritas explícitamente por el usuario y no acciones
 autónomas del agente.

 ### 3. Clasificador de comandos

 Crear funciones puras y testeables, posiblemente en:

 ```text
   packages/coding-agent/examples/extensions/modes-utils.ts
 ```

 El clasificador devolverá una estructura similar a:

 ```ts
   {
      level: "none" | "yellow" | "red";
      reason: string;
      consequences: string;
   }
 ```

 Además de detectar patrones individuales, se revisarán:

 - Comandos encadenados con &&, ; o |.
 - Redirecciones (>, >>).
 - Comandos ejecutados desde sh -c, bash -c o similares.
 - Variantes con mayúsculas y espacios.
 - Rutas y argumentos largos.

 El clasificador no garantizará seguridad absoluta; será una barrera de confirmación, no un sandbox.

 ### 4. Diálogo de confirmación

 Para la interfaz TUI se utilizará un diálogo que muestre:

 ```text
   RIESGO ALTO

   Comando:
   rm -rf ./build

   Consecuencia:
   Puede eliminar archivos y directorios de forma recursiva.

   ¿Permitir esta ejecución?
 ```

 - Amarillo para riesgo moderado.
 - Rojo para riesgo alto.
 - La decisión será válida solo para esa llamada.
 - No se guardarán permisos permanentes por comando.

 En RPC se utilizará el mecanismo de selección o confirmación disponible, con una representación textual equivalente.

 ### 5. Etiqueta en la caja de texto

 La extensión utilizará un editor basado en CustomEditor, siguiendo el patrón de:

 ```text
   packages/coding-agent/examples/extensions/border-status-editor.ts
 ```

 La línea inferior del borde mostrará, por ejemplo:

 ```text
   MODE: MANUAL · Ctrl+Shift+M
 ```

 Ejemplos:

 ```text
   MODE: AUTO · Ctrl+Shift+M
   MODE: MANUAL · Ctrl+Shift+M
   MODE: EDIT · Ctrl+Shift+M
 ```

 El cambio de modo deberá solicitar una nueva renderización del editor para que la etiqueta se actualice inmediatamente.

 La implementación debe conservar el comportamiento normal del editor y delegar la edición de texto a CustomEditor.

 ### 6. Atajo de teclado

 Registrar el atajo mediante la API de extensiones:

 ```ts
   pi.registerShortcut(Key.ctrlShift("m"), {
      description: "Cambiar modo de permisos",
      handler: async (ctx) => {
         // Cambiar manual → edit → auto.
      },
   });
 ```

 No se usará una comprobación manual de teclas ni un listener crudo para Ctrl+Shift+M.

 La combinación deberá aparecer en /hotkeys.

 ### 7. Compatibilidad con permission-gate

 No se deben cargar simultáneamente:

 ```text
   permission-gate.ts
   modes.ts
 ```

 De lo contrario, ambas extensiones podrían mostrar confirmaciones duplicadas para el mismo comando.

 La extensión permission-gate.ts puede permanecer en los ejemplos como extensión independiente, pero la documentación indicará que modes la
 sustituye para el control general de permisos.

 Pruebas

 Crear pruebas para:

 ### Estado y cambio de modo

 - Inicia en manual.
 - Cambia en el orden correcto.
 - Vuelve a manual después de auto.
 - Una sesión nueva reinicia el modo.
 - No se guarda estado persistente.
 - La etiqueta visual refleja el modo activo.

 ### Herramientas

 - Las herramientas de lectura nunca solicitan confirmación.
 - auto permite edit y write.
 - manual solicita confirmación para bash, edit y write.
 - edit permite edit y write, pero solicita confirmación para Bash.
 - auto permite Bash normal.
 - auto solicita confirmación para Bash amarillo y rojo.
 - powershell no es interceptado.

 ### Decisiones del usuario

 - Aceptar permite ejecutar la herramienta.
 - Rechazar no ejecuta la herramienta.
 - Rechazar devuelve un resultado bloqueado con un motivo claro.
 - La sesión continúa después de rechazar.
 - Sin interfaz de usuario, las acciones que requieren confirmación se bloquean.

 ### Llamadas anidadas

 - Una llamada directa a bash queda protegida.
 - Una llamada a bash ejecutada desde codemode también queda protegida.
 - El parentToolCallId no evita la validación.
 - Una herramienta anidada de lectura sigue funcionando sin confirmación.

 ### Clasificador

 Añadir casos para:

 - Comandos seguros.
 - Patrones amarillos.
 - Patrones rojos.
 - Variaciones de mayúsculas y espacios.
 - Comandos encadenados.
 - Redirecciones.
 - Falsos positivos básicos.

 Documentación

 Actualizar:

 ```text
   packages/coding-agent/examples/extensions/README.md
 ```

 Incluir:

 - Descripción de modes.
 - Modos disponibles.
 - Tecla Ctrl+Shift+M.
 - Ejemplos de advertencias amarillas y rojas.
 - Advertencia sobre no cargar simultáneamente permission-gate.
 - Limitación: el clasificador no sustituye un sandbox de sistema operativo.