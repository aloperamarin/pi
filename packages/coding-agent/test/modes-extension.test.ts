import { afterEach, describe, expect, it, vi } from "vitest";
import modesExtension from "../examples/extensions/modes.ts";
import type { ExtensionAPI, ExtensionContext, ToolCallEvent } from "../src/core/extensions/types.ts";

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CustomEditor: class {
		render(_width: number): string[] {
			return ["top", "bottom"];
		}

		borderColor(text: string): string {
			return text;
		}
	},
}));

vi.mock("@earendil-works/pi-tui", () => ({
	Key: { ctrlShift: (key: string) => `ctrl+shift+${key}` },
	truncateToWidth: (text: string, width: number) => text.slice(0, width),
	visibleWidth: (text: string) => text.length,
}));

type ToolCallHandler = (event: ToolCallEvent, ctx: ExtensionContext) => Promise<unknown> | unknown;
type ContextHandler = (event: unknown, ctx: ExtensionContext) => Promise<unknown> | unknown;
type ShortcutHandler = (ctx: ExtensionContext) => Promise<void> | void;
type CommandHandler = (args: string, ctx: ExtensionContext) => Promise<void> | void;

interface RegisteredExtension {
	shortcut: string | undefined;
	shortcutHandler: ShortcutHandler | undefined;
	commandHandler: CommandHandler | undefined;
	toolCallHandler: ToolCallHandler | undefined;
	sessionStartHandler: ContextHandler | undefined;
}

function createExtension(): RegisteredExtension {
	const registered: RegisteredExtension = {
		shortcut: undefined,
		shortcutHandler: undefined,
		commandHandler: undefined,
		toolCallHandler: undefined,
		sessionStartHandler: undefined,
	};
	const api = {
		registerShortcut(shortcut: string, options: { handler: ShortcutHandler }) {
			registered.shortcut = shortcut;
			registered.shortcutHandler = options.handler;
		},
		registerCommand(_name: string, options: { handler: CommandHandler }) {
			registered.commandHandler = options.handler;
		},
		on(event: string, handler: ContextHandler | ToolCallHandler) {
			if (event === "tool_call") registered.toolCallHandler = handler as ToolCallHandler;
			if (event === "session_start") registered.sessionStartHandler = handler as ContextHandler;
		},
	};
	modesExtension(api as unknown as ExtensionAPI);
	return registered;
}

function createContext(
	options: {
		hasUI?: boolean;
		choice?: string | undefined;
		onSelect?: (title: string) => void;
		onEditorFactory?: (factory: unknown) => void;
	} = {},
): ExtensionContext {
	return {
		mode: "tui",
		hasUI: options.hasUI ?? true,
		ui: {
			select: async (title: string) => {
				options.onSelect?.(title);
				return options.choice;
			},
			notify: () => {},
			setEditorComponent: (factory: unknown) => options.onEditorFactory?.(factory),
			theme: { fg: (color: string, text: string) => `[${color}]${text}` },
		},
	} as unknown as ExtensionContext;
}

function toolCall(
	toolName: "bash" | "edit" | "write",
	input: Record<string, unknown>,
	parentToolCallId?: string,
): ToolCallEvent {
	return { toolCallId: "call-1", toolName, input, parentToolCallId } as unknown as ToolCallEvent;
}

describe("modes extension", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("registers Ctrl+Shift+M, shows the mode in the editor border, and starts each session in manual mode", async () => {
		const extension = createExtension();
		let editorFactory: unknown;
		const ctx = createContext({
			onEditorFactory: (factory) => {
				editorFactory = factory;
			},
		});
		expect(extension.shortcut).toBe("ctrl+shift+m");

		await extension.sessionStartHandler?.({}, ctx);
		expect(editorFactory).toBeTypeOf("function");
		const editor = (
			editorFactory as (tui: unknown, theme: unknown, keybindings: unknown) => { render(width: number): string[] }
		)({ requestRender: () => {} }, {}, {});
		expect(editor.render(80).at(-1)).toContain("MODE: MANUAL");

		await extension.commandHandler?.("auto", ctx);
		expect(editor.render(80).at(-1)).toContain("MODE: AUTO");
		const autoResult = await extension.toolCallHandler?.(toolCall("bash", { command: "pwd" }), ctx);
		expect(autoResult).toBeUndefined();

		await extension.sessionStartHandler?.({}, ctx);
		const manualResult = await extension.toolCallHandler?.(toolCall("bash", { command: "pwd" }), ctx);
		expect(manualResult).toMatchObject({ block: true });
	});

	it("cycles manual, edit, auto, and manual with the shortcut", async () => {
		const extension = createExtension();
		const ctx = createContext();
		const safeBash = toolCall("bash", { command: "pwd" });

		expect(await extension.toolCallHandler?.(safeBash, ctx)).toMatchObject({ block: true });
		await extension.shortcutHandler?.(ctx);
		expect(await extension.toolCallHandler?.(safeBash, ctx)).toMatchObject({ block: true });
		await extension.shortcutHandler?.(ctx);
		expect(await extension.toolCallHandler?.(safeBash, ctx)).toBeUndefined();
		await extension.shortcutHandler?.(ctx);
		expect(await extension.toolCallHandler?.(safeBash, ctx)).toMatchObject({ block: true });
	});

	it("asks before edits and writes in manual mode", async () => {
		const extension = createExtension();
		const titles: string[] = [];
		const ctx = createContext({ choice: "Deny", onSelect: (title) => titles.push(title) });

		const editResult = await extension.toolCallHandler?.(
			toolCall("edit", { path: "src/file.ts", edits: [{ oldText: "old", newText: "new" }] }),
			ctx,
		);
		const writeResult = await extension.toolCallHandler?.(
			toolCall("write", { path: "src/new.ts", content: "export {};" }),
			ctx,
		);

		expect(editResult).toMatchObject({ block: true });
		expect(writeResult).toMatchObject({ block: true });
		expect(titles).toHaveLength(2);
		expect(titles[0]).toContain("Acción\nedit src/file.ts");
		expect(titles[1]).toContain("Acción\nwrite src/new.ts");
		expect(titles[0]).toContain("[warning]APROBACIÓN REQUERIDA");
		expect(titles[0]).not.toContain("Modo:");
		expect(titles[0]).not.toContain("Motivo:");
		expect(titles[0]).toContain("Consecuencia: Modificar el contenido del archivo indicado.");
	});

	it("uses a green compact approval for low-risk Bash", async () => {
		const extension = createExtension();
		const titles: string[] = [];
		const ctx = createContext({ choice: "Deny", onSelect: (title) => titles.push(title) });

		const result = await extension.toolCallHandler?.(toolCall("bash", { command: "pwd" }), ctx);

		expect(result).toMatchObject({ block: true });
		expect(titles[0]).toContain("[success]APROBACIÓN REQUERIDA");
		expect(titles[0]).toContain("Acción\nbash pwd");
		expect(titles[0]).not.toContain("Consecuencia:");
		expect(titles[0]).not.toContain("Modo:");
		expect(titles[0]).not.toContain("Motivo:");
	});

	it("allows normal Bash in auto mode and confirms dangerous Bash", async () => {
		const extension = createExtension();
		const selections: string[] = [];
		const ctx = createContext({ choice: "Allow once", onSelect: (title) => selections.push(title) });
		await extension.commandHandler?.("auto", ctx);

		expect(await extension.toolCallHandler?.(toolCall("bash", { command: "pwd" }), ctx)).toBeUndefined();
		expect(
			await extension.toolCallHandler?.(toolCall("bash", { command: "rm -rf ./build" }, "codemode-1"), ctx),
		).toBeUndefined();
		expect(selections).toHaveLength(1);
		expect(selections[0]).toContain("[error]APROBACIÓN REQUERIDA");
		expect(selections[0]).toContain("Acción\nbash rm -rf ./build");
		expect(selections[0]).toContain("Consecuencia:");
		expect(selections[0]).toContain("llamada anidada");
	});

	it("blocks approval-required tools without a UI", async () => {
		const extension = createExtension();
		const ctx = createContext({ hasUI: false });
		const result = await extension.toolCallHandler?.(toolCall("bash", { command: "pwd" }), ctx);

		expect(result).toMatchObject({ block: true });
		expect(result).toMatchObject({ reason: expect.stringContaining("no UI") });
	});
});
