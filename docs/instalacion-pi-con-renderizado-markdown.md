# Instalar Pi con renderizado Markdown de respuestas

Esta guía explica cómo usar una versión de Pi que renderiza las respuestas finales del agente sin mostrar los marcadores sintácticos de Markdown como `###` o las líneas de apertura y cierre de los bloques de código.

## Qué se modificó

El renderizado se ajustó en el núcleo de Pi, no en una extensión de subagentes:

- `packages/tui/src/components/markdown.ts`
  - Añade las opciones `showHeadingMarkers` y `showCodeBlockMarkers`.
- `packages/coding-agent/src/modes/interactive/components/assistant-message.ts`
  - Las respuestas del agente usan ambas opciones con valor `false`.
- Se añadieron pruebas en:
  - `packages/tui/test/markdown.test.ts`
  - `packages/coding-agent/test/assistant-message.test.ts`

Los encabezados siguen siendo visibles y mantienen su estilo. El código conserva su indentación y resaltado de sintaxis. Los marcadores de listas se mantienen como elementos visuales.

## Probar directamente desde el repositorio

La forma más rápida de probar los cambios sin modificar la instalación global es ejecutar Pi desde el código fuente:

```bash
cd /Users/alopmar/Documents/Github/pi
./pi-test.sh
```

Este comando usa el código fuente actual del repositorio. `/reload` no es suficiente para aplicar cambios del núcleo: solo recarga extensiones y recursos.

## Crear un build local

Para generar el bundle ejecutable de Pi:

```bash
cd /Users/alopmar/Documents/Github/pi
npm run build
```

El bundle resultante se genera en:

```text
packages/coding-agent/dist/bundle/cli.js
```

## Usar el build local como `pi`

El repositorio incluye `scripts/auto-pi.sh`, que ejecuta el bundle local generado por `npm run build`.

```bash
cd /Users/alopmar/Documents/Github/pi
npm run build
mkdir -p "$HOME/.local/bin"
ln -sf "$PWD/scripts/auto-pi.sh" "$HOME/.local/bin/pi"
```

Añade `~/.local/bin` al principio del `PATH` de tu shell:

```bash
export PATH="$HOME/.local/bin:$PATH"
hash -r
```

Para hacerlo permanente en macOS con zsh:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
```

Comprueba qué ejecutable se está usando:

```bash
type -a pi
```

La salida debe mostrar primero:

```text
/Users/alopmar/.local/bin/pi
```

Después reinicia Pi.

## Comprobar que se está usando la versión correcta

```bash
command -v pi
pi --version
```

Si aparece primero `~/.pi/agent/bin/pi`, todavía se está usando la instalación global administrada por el instalador de Pi, no el build local.

## Verificación de los cambios

Ejecutar las pruebas específicas:

```bash
cd /Users/alopmar/Documents/Github/pi/packages/tui
node --test test/markdown.test.ts

cd /Users/alopmar/Documents/Github/pi/packages/coding-agent
node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/assistant-message.test.ts
```

Ejecutar la comprobación completa desde la raíz:

```bash
cd /Users/alopmar/Documents/Github/pi
npm run check
```

## Diferencia con la instalación global administrada

La instalación administrada por Pi usa versiones empaquetadas en:

```text
~/.pi/agent/install/releases/<version>/
```

`pi update` actualiza esas versiones publicadas, pero no incorpora cambios locales del repositorio. Para probar modificaciones propias hay que usar `./pi-test.sh` o configurar `scripts/auto-pi.sh` como se explica arriba.
