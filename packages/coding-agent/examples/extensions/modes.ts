import {
	type BashToolCallEvent,
	CustomEditor,
	type EditToolCallEvent,
	type ExtensionAPI,
	type ExtensionContext,
	type KeybindingsManager,
	type ToolCallEvent,
	type WriteToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { type EditorTheme, Key, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
export type PermissionMode = "auto" | "manual" | "edit";
export type WarningLevel = "yellow" | "red";

export interface BashRisk {
	level: WarningLevel | undefined;
	reason: string;
	consequences: string;
}

interface RiskRule {
	pattern: RegExp;
	reason: string;
	consequences: string;
}

const RED_RULES: readonly RiskRule[] = [
	{
		pattern: /\brm\b(?=[^\n]*(?:\s|^)-(?:[^\n]*r[^\n]*f|[^\n]*f[^\n]*r)|[^\n]*--recursive\b)/i,
		reason: "Borrado recursivo o forzado",
		consequences: "Puede eliminar muchos archivos o directorios sin posibilidad sencilla de recuperación.",
	},
	{
		pattern: /\b(?:sudo|su|doas)\b/i,
		reason: "Ejecución con privilegios elevados",
		consequences: "Puede modificar el sistema y acceder a recursos que el usuario normal no puede modificar.",
	},
	{
		pattern: /\bgit\s+(?:reset\s+--hard|clean\s+-(?:[^\s]*f[^\s]*d|[^\s]*d[^\s]*f))/i,
		reason: "Eliminación o pérdida de cambios de Git",
		consequences: "Puede descartar cambios locales de forma irreversible.",
	},
	{
		pattern: /\b(?:chmod|chown|chgrp)\b[^\n]*\b777\b/i,
		reason: "Permisos de archivo excesivamente amplios",
		consequences: "Puede dejar archivos accesibles o modificables por cualquier usuario del sistema.",
	},
	{
		pattern: /\b(?:mkfs|shred|reboot|shutdown)\b/i,
		reason: "Operación potencialmente destructiva del sistema",
		consequences: "Puede destruir datos, reiniciar el equipo o interrumpir servicios.",
	},
	{
		pattern: /\bdd\b[^\n]*(?:\bif=|\bof=)|\b(?:curl|wget)\b[^\n]*\|\s*(?:sh|bash|zsh)\b/i,
		reason: "Escritura directa o ejecución de contenido remoto",
		consequences: "Puede sobrescribir dispositivos, ejecutar código remoto o modificar el sistema sin revisión.",
	},
];

const YELLOW_RULES: readonly RiskRule[] = [
	{
		pattern: /\b(?:curl|wget|ssh|scp|rsync)\b/i,
		reason: "Acceso a red o a otro equipo",
		consequences: "Puede enviar datos, descargar contenido o modificar recursos remotos.",
	},
	{
		pattern:
			/\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|remove|update|upgrade|publish|link|ci)\b|\b(?:pip|pip3|brew|apt(?:-get)?)\s+(?:install|uninstall|remove|update|upgrade)\b/i,
		reason: "Instalación o modificación de dependencias",
		consequences: "Puede descargar código, ejecutar scripts de instalación y cambiar el entorno del proyecto.",
	},
	{
		pattern: /\brm\b/i,
		reason: "Borrado de archivos",
		consequences: "Puede eliminar archivos del proyecto o del sistema.",
	},
	{
		pattern: /(?:^|[^>])>(?!>)|>>/,
		reason: "Escritura mediante redirección de shell",
		consequences: "Puede crear archivos o sobrescribir contenido existente.",
	},
	{
		pattern: /\bgit\s+(?:add|commit|push|pull|merge|rebase|checkout|stash|revert|cherry-pick|tag|branch\s+-[dD])\b/i,
		reason: "Cambio de estado o historial de Git",
		consequences: "Puede cambiar archivos, ramas, historial local o contenido remoto.",
	},
	{
		pattern: /\b(?:mv|cp|mkdir|touch|chmod|chown|chgrp|ln|truncate|tee)\b|\b(?:sed|perl)\b[^\n]*\s-i(?:\s|$)/i,
		reason: "Modificación de archivos mediante shell",
		consequences: "Puede crear, mover, copiar o modificar archivos fuera de las herramientas de edición de Pi.",
	},
];

function findRisk(rules: readonly RiskRule[], command: string): BashRisk | undefined {
	for (const rule of rules) {
		if (rule.pattern.test(command)) {
			return { level: rules === RED_RULES ? "red" : "yellow", reason: rule.reason, consequences: rule.consequences };
		}
	}
	return undefined;
}

export function classifyBashCommand(command: string): BashRisk {
	return (
		findRisk(RED_RULES, command) ??
		findRisk(YELLOW_RULES, command) ?? {
			level: undefined,
			reason: "Comando Bash no clasificado como peligroso",
			consequences: "No se detectó un patrón de riesgo conocido.",
		}
	);
}

export function describeBashCommand(command: string): string {
	const normalized = command.trim();
	if (/\bfind\b/i.test(normalized)) return "Buscar archivos y directorios con los filtros indicados.";
	if (/\b(?:rg|grep)\b/i.test(normalized)) return "Buscar texto dentro de archivos.";
	if (/\b(?:ls|eza)\b/i.test(normalized)) return "Listar archivos y directorios.";
	if (/\b(?:cat|head|tail|less|more)\b/i.test(normalized)) return "Leer el contenido de uno o más archivos.";
	if (/^\s*pwd\b/i.test(normalized)) return "Mostrar el directorio de trabajo actual.";
	if (/\bgit\s+(?:status|diff|log|show|branch|remote)\b/i.test(normalized)) {
		return "Consultar el estado, los cambios o el historial del repositorio.";
	}
	if (/\b(?:npm|pnpm|yarn|bun|pip|pip3|brew|apt(?:-get)?)\b/i.test(normalized)) {
		return "Instalar, actualizar o modificar dependencias del entorno.";
	}
	if (/\b(?:curl|wget|ssh|scp|rsync)\b/i.test(normalized)) return "Acceder a contenido o servicios remotos.";
	if (/\b(?:sudo|su|doas)\b/i.test(normalized)) return "Ejecutar un comando con permisos elevados.";
	if (/\brm\b/i.test(normalized)) return "Eliminar archivos o directorios.";
	if (/\b(?:mv|cp|mkdir|touch|chmod|chown|chgrp|ln|truncate|tee)\b/i.test(normalized)) {
		return "Crear o modificar archivos desde el shell.";
	}
	return "Ejecutar el comando Bash solicitado.";
}

export function requiresApproval(mode: PermissionMode, toolName: string, risk: BashRisk): boolean {
	if (toolName === "edit" || toolName === "write") return mode === "manual";
	if (toolName === "bash") return mode === "manual" || mode === "edit" || risk.level !== undefined;
	return false;
}

export function nextPermissionMode(mode: PermissionMode): PermissionMode {
	if (mode === "manual") return "edit";
	if (mode === "edit") return "auto";
	return "manual";
}

function fitBorder(
	left: string,
	right: string,
	width: number,
	border: (text: string) => string,
	fill: (text: string) => string = border,
): string {
	if (width <= 0) return "";
	if (width === 1) return border("─");

	let leftText = left;
	let rightText = right;
	const fixedWidth = 2;
	const minimumGap = 3;

	while (
		fixedWidth + visibleWidth(leftText) + visibleWidth(rightText) + minimumGap > width &&
		visibleWidth(rightText) > 0
	) {
		rightText = truncateToWidth(rightText, Math.max(0, visibleWidth(rightText) - 1), "");
	}
	while (
		fixedWidth + visibleWidth(leftText) + visibleWidth(rightText) + minimumGap > width &&
		visibleWidth(leftText) > 0
	) {
		leftText = truncateToWidth(leftText, Math.max(0, visibleWidth(leftText) - 1), "");
	}

	const gapWidth = Math.max(0, width - fixedWidth - visibleWidth(leftText) - visibleWidth(rightText));
	return `${border("─")}${leftText}${fill("─".repeat(gapWidth))}${rightText}${border("─")}`;
}

function modeColor(mode: PermissionMode): "accent" | "success" | "warning" {
	if (mode === "auto") return "success";
	if (mode === "edit") return "accent";
	return "warning";
}

class ModesEditor extends CustomEditor {
	private readonly getMode: () => PermissionMode;
	private readonly getModeLabel: (mode: PermissionMode) => string;

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		getMode: () => PermissionMode,
		getModeLabel: (mode: PermissionMode) => string,
	) {
		super(tui, theme, keybindings, { paddingX: 0 });
		this.getMode = getMode;
		this.getModeLabel = getModeLabel;
	}

	render(width: number): string[] {
		const lines = super.render(width);
		if (lines.length < 2) return lines;

		const mode = this.getMode();
		const label = this.getModeLabel(mode);
		const keyHint = " Ctrl+Shift+M ";
		const borderColor = (text: string) => this.borderColor(text);
		lines[lines.length - 1] = fitBorder(label, keyHint, width, borderColor);
		return lines;
	}
}

type ManagedToolCallEvent = BashToolCallEvent | EditToolCallEvent | WriteToolCallEvent;

interface ToolRequest {
	summary: string;
	description: string;
	risk: BashRisk;
}

function getToolRequest(event: ManagedToolCallEvent): ToolRequest {
	if (event.toolName === "bash") {
		return {
			summary: `bash ${event.input.command}`,
			description: describeBashCommand(event.input.command),
			risk: classifyBashCommand(event.input.command),
		};
	}
	if (event.toolName === "edit") {
		return {
			summary: `edit ${event.input.path} (${event.input.edits.length} replacement${event.input.edits.length === 1 ? "" : "s"})`,
			description: "Modificar el contenido del archivo indicado.",
			risk: {
				level: "yellow",
				reason: "Modificación de archivos",
				consequences: "Puede cambiar el contenido del archivo indicado.",
			},
		};
	}
	return {
		summary: `write ${event.input.path}`,
		description: "Crear un archivo o reemplazar completamente su contenido.",
		risk: {
			level: "yellow",
			reason: "Creación o sobrescritura de archivos",
			consequences: "Puede crear un archivo o reemplazar completamente su contenido.",
		},
	};
}

function formatApprovalTitle(
	ctx: ExtensionContext,
	event: ToolCallEvent,
	summary: string,
	description: string,
	risk: BashRisk,
): string {
	const color = risk.level === "red" ? "error" : risk.level === "yellow" ? "warning" : "success";
	const lines = [ctx.ui.theme.fg(color, "APROBACIÓN REQUERIDA"), "", "Acción", summary];
	if (risk.level !== undefined) lines.push("", `Consecuencia: ${description}`);
	if (event.parentToolCallId) lines.push("", "Origen: llamada anidada");
	lines.push("", "¿Permitir esta acción una sola vez?");
	return lines.join("\n");
}

export default function modesExtension(pi: ExtensionAPI): void {
	let mode: PermissionMode = "manual";
	let activeTui: TUI | undefined;

	function installEditor(ctx: ExtensionContext): void {
		if (ctx.mode !== "tui") return;
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			activeTui = tui;
			return new ModesEditor(
				tui,
				theme,
				keybindings,
				() => mode,
				(currentMode) => ctx.ui.theme.fg(modeColor(currentMode), ` MODE: ${currentMode.toUpperCase()} `),
			);
		});
	}

	function setMode(nextMode: PermissionMode, ctx: ExtensionContext): void {
		mode = nextMode;
		activeTui?.requestRender();
		if (ctx.hasUI) ctx.ui.notify(`Permission mode: ${mode}`, "info");
	}

	pi.registerShortcut(Key.ctrlShift("m"), {
		description: "Cycle permission mode",
		handler: async (ctx) => setMode(nextPermissionMode(mode), ctx),
	});

	pi.registerCommand("modes", {
		description: "Show or set the permission mode (auto, manual, edit)",
		handler: async (args, ctx) => {
			const requested = args.trim().toLowerCase();
			if (!requested) {
				ctx.ui.notify(`Permission mode: ${mode}`, "info");
				return;
			}
			if (requested !== "auto" && requested !== "manual" && requested !== "edit") {
				ctx.ui.notify(`Unknown permission mode: ${requested}. Use auto, manual, or edit.`, "error");
				return;
			}
			setMode(requested, ctx);
		},
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash" && event.toolName !== "edit" && event.toolName !== "write") return;

		const managedEvent =
			event.toolName === "bash"
				? (event as BashToolCallEvent)
				: event.toolName === "edit"
					? (event as EditToolCallEvent)
					: (event as WriteToolCallEvent);
		const request = getToolRequest(managedEvent);
		if (!requiresApproval(mode, event.toolName, request.risk)) return;

		if (!ctx.hasUI) {
			return {
				block: true,
				reason: `Permission mode "${mode}" requires user approval for ${event.toolName}, but no UI is available.`,
			};
		}

		const choice = await ctx.ui.select(
			formatApprovalTitle(ctx, event, request.summary, request.description, request.risk),
			["Allow once", "Deny"],
		);
		if (choice === "Allow once") return;

		return {
			block: true,
			reason: `Blocked by the user in permission mode "${mode}": ${request.summary}`,
		};
	});

	pi.on("session_start", (_event, ctx) => {
		mode = "manual";
		activeTui = undefined;
		installEditor(ctx);
	});

	pi.on("session_shutdown", () => {
		activeTui = undefined;
		mode = "manual";
	});
}
