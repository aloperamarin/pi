import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
	Container,
	ScrollView,
	Text,
	type TUI,
	TuiAltScreen,
	type TuiMouseEvent,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { AgentActivityComponent, getTranscriptComponents } from "../src/modes/interactive/components/agent-activity.ts";
import { AssistantMessageComponent } from "../src/modes/interactive/components/assistant-message.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const createAssistant = (message: ReturnType<typeof fauxAssistantMessage>) => new AssistantMessageComponent(message);

function addTool(
	group: AgentActivityComponent,
	name: string,
	output: string,
	ui: TUI,
	selfRendered = false,
): ToolExecutionComponent {
	const tool = new ToolExecutionComponent(
		name,
		name,
		{ path: `${name}.ts` },
		{ showImages: false },
		selfRendered
			? {
					renderShell: "self",
					renderCall: () => new Text(`custom ${name}`, 0, 0),
					renderResult: () => new Text(output, 0, 0),
				}
			: undefined,
		ui,
		process.cwd(),
	);
	group.addTool(tool);
	tool.updateResult({ content: [{ type: "text", text: output }], isError: false });
	return tool;
}

function click(group: AgentActivityComponent, text: string, overrides: Partial<TuiMouseEvent> = {}): void {
	const lines = group.render(100);
	const y = lines.findIndex((line) => stripAnsi(line).includes(text));
	expect(y).toBeGreaterThanOrEqual(0);
	group.handleMouse({
		type: "click",
		button: "left",
		x: 1,
		y,
		screenX: 1,
		screenY: y,
		width: 100,
		height: lines.length,
		shift: false,
		alt: false,
		ctrl: false,
		clickCount: 1,
		...overrides,
	});
}

function render(group: AgentActivityComponent): string {
	return stripAnsi(group.render(100).join("\n"));
}

describe("Agent activity", () => {
	beforeEach(() => initTheme("dark"));

	test("shows work live, then collapses everything except the final response without changing messages", () => {
		const group = new AgentActivityComponent(createAssistant, Date.now() - 43000);
		const ui = { requestRender: vi.fn() } as unknown as TUI;
		const intermediate = fauxAssistantMessage(
			[
				{ type: "thinking", thinking: "examining files" },
				{ type: "text", text: "Checking the source" },
				fauxToolCall("read", { path: "file.ts" }),
			],
			{ stopReason: "toolUse" },
		);
		group.addAssistant(createAssistant(intermediate), intermediate);
		addTool(group, "read", "SOURCE_CONTENT", ui);
		const final = fauxAssistantMessage([
			{ type: "thinking", thinking: "final reasoning" },
			{ type: "text", text: "The final answer" },
		]);
		group.addAssistant(createAssistant(final), final);
		const original = JSON.stringify([intermediate, final]);

		expect(render(group)).toContain("SOURCE_CONTENT");
		expect(render(group)).toContain("Checking the source");
		expect(render(group)).toContain("final reasoning");
		group.finish();
		const collapsed = render(group);
		expect(collapsed).toContain("Completed 3 steps · 43s");
		expect(collapsed).toContain("The final answer");
		expect(collapsed).not.toContain("SOURCE_CONTENT");
		expect(collapsed).not.toContain("Checking the source");
		expect(collapsed).not.toContain("reasoning");

		click(group, "Completed");
		expect(render(group)).toContain("Checking the source");
		expect(render(group)).toContain("final reasoning");
		expect(render(group)).toContain("read path=");
		expect(render(group)).not.toContain("SOURCE_CONTENT");
		click(group, "read path=");
		expect(render(group)).toContain("SOURCE_CONTENT");
		click(group, "Completed");
		expect(render(group)).not.toContain("SOURCE_CONTENT");
		click(group, "Completed");
		expect(render(group)).toContain("SOURCE_CONTENT");
		expect(JSON.stringify([intermediate, final])).toBe(original);
		expect(render(group).match(/The final answer/g)).toHaveLength(1);
		expect(
			group
				.render(100)
				.join("\n")
				.match(/\x1b\]133;A\x07/g),
		).toHaveLength(1);
	});

	test("does not add an empty disclosure for a plain answer, and finishes idempotently", () => {
		const group = new AgentActivityComponent(createAssistant);
		const message = fauxAssistantMessage("Just an answer");
		group.addAssistant(createAssistant(message), message);
		group.finish();
		group.finish();
		expect(render(group)).toContain("Just an answer");
		expect(render(group)).not.toContain("Completed");
		expect(render(group).match(/Just an answer/g)).toHaveLength(1);
	});

	test.each(["aborted", "error", "length"] as const)("keeps %s visible outside collapsed activity", (stopReason) => {
		const group = new AgentActivityComponent(createAssistant);
		addTool(group, "write", "OUTPUT", { requestRender: vi.fn() } as unknown as TUI);
		const message = fauxAssistantMessage(
			[
				{ type: "thinking", thinking: "reasoning" },
				{ type: "text", text: "Partial response" },
			],
			{ stopReason, errorMessage: stopReason === "error" ? "Connection failed" : undefined },
		);
		group.addAssistant(createAssistant(message), message);
		group.finish();
		const result = render(group);
		expect(result).toContain("Partial response");
		expect(result).toContain(
			stopReason === "aborted"
				? "Operation aborted"
				: stopReason === "error"
					? "Connection failed"
					: "Response was truncated",
		);
		expect(result).not.toContain("reasoning");
		expect(result).not.toContain("OUTPUT");
	});

	test("reports failed tools and interrupted tool-call messages even without a final answer", () => {
		const group = new AgentActivityComponent(createAssistant);
		const message = fauxAssistantMessage([fauxToolCall("read", {})], { stopReason: "aborted" });
		group.addAssistant(createAssistant(message), message);
		const tool = addTool(group, "read", "OUTPUT", { requestRender: vi.fn() } as unknown as TUI);
		tool.updateResult({ content: [{ type: "text", text: "DENIED" }], isError: true });
		group.finish();
		expect(render(group)).toContain("Interrupted");
		expect(render(group)).toContain("1 failed tool");
		expect(render(group)).toContain("Operation aborted");
		click(group, "Interrupted");
		expect(render(group)).toContain("[failed]");
		click(group, "read");
		expect(render(group)).toContain("DENIED");
	});

	test("expands tools independently, including self-framed extension renderers", () => {
		const group = new AgentActivityComponent(createAssistant);
		const ui = { requestRender: vi.fn() } as unknown as TUI;
		addTool(group, "first", "FIRST_OUTPUT", ui);
		addTool(group, "second", "SECOND_OUTPUT", ui, true);
		group.finish();
		click(group, "Completed");
		click(group, "second path=");
		expect(render(group)).toContain("SECOND_OUTPUT");
		expect(render(group)).not.toContain("FIRST_OUTPUT");
		click(group, "second path=");
		expect(render(group)).not.toContain("SECOND_OUTPUT");
		group.setExpanded(true);
		expect(render(group)).toContain("FIRST_OUTPUT");
		expect(render(group)).toContain("SECOND_OUTPUT");
		group.setExpanded(false);
		expect(render(group)).not.toContain("path=");
	});

	test("does not toggle on press, drag, wheel or right click", () => {
		const group = new AgentActivityComponent(createAssistant);
		addTool(group, "read", "OUTPUT", { requestRender: vi.fn() } as unknown as TUI);
		group.finish();
		for (const type of ["press", "drag", "wheel"] as const) click(group, "Completed", { type });
		click(group, "Completed", { button: "right" });
		expect(render(group)).not.toContain("path=");
	});

	test("keeps hidden content reachable for settings and theme changes, and fits narrow widths", () => {
		const group = new AgentActivityComponent(createAssistant);
		const tool = addTool(group, "read", "OUTPUT", { requestRender: vi.fn() } as unknown as TUI);
		const message = fauxAssistantMessage([
			{ type: "thinking", thinking: "reasoning" },
			{ type: "text", text: "answer" },
		]);
		group.addAssistant(createAssistant(message), message);
		group.finish();
		const transcript = new Container();
		transcript.addChild(group);
		const components = [...getTranscriptComponents(transcript)];
		expect(components).toContain(tool);
		expect(components.filter((component) => component instanceof AssistantMessageComponent)).toHaveLength(2);
		for (const component of components) {
			if (component instanceof AssistantMessageComponent) component.setHideThinkingBlock(true);
		}
		initTheme("light");
		group.invalidate();
		click(group, "Completed");
		expect(render(group)).toContain("Thinking...");
		expect(render(group)).not.toContain("reasoning");
		for (const width of [1, 8, 24, 80]) {
			expect(group.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
		}
	});

	test("routes real fullscreen mouse sequences through group and tool headers without stealing editor focus", async () => {
		const terminal = new VirtualTerminal(100, 30);
		const ui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
		const group = new AgentActivityComponent(createAssistant, undefined, 1, () => {
			transcript.scrollTo(transcript.scrollTop, { disableFollow: true });
			ui.resetTextSelection();
		});
		const transcript = new ScrollView(group, { follow: "end", primary: true });
		ui.setLayoutRoot(transcript);
		addTool(group, "read", Array.from({ length: 60 }, (_, i) => `CLICK_OUTPUT_${i}`).join("\n"), ui);
		const message = fauxAssistantMessage("Final answer");
		group.addAssistant(createAssistant(message), message);
		group.finish();
		ui.addChild(group);
		const editor = { render: () => ["editor"], invalidate: () => {}, handleInput: vi.fn() };
		ui.addChild(editor);
		ui.setFocus(editor);
		ui.start();
		try {
			const clickRow = async (text: string) => {
				await terminal.waitForRender();
				const row = terminal.getViewport().findIndex((line) => line.includes(text)) + 1;
				expect(row).toBeGreaterThan(0);
				terminal.sendInput(`\x1b[<0;2;${row}M`);
				terminal.sendInput(`\x1b[<0;2;${row}m`);
				await terminal.waitForRender();
			};
			await terminal.waitForRender();
			const headerRow = terminal.getViewport().findIndex((line) => line.includes("Completed")) + 1;
			terminal.sendInput(`\x1b[<0;2;${headerRow}M`);
			terminal.sendInput(`\x1b[<32;8;${headerRow}M`);
			terminal.sendInput(`\x1b[<0;8;${headerRow}m`);
			await terminal.waitForRender();
			expect(ui.hasActiveSelection()).toBe(true);
			expect(terminal.getViewport().join("\n")).not.toContain("read path=");
			await clickRow("Completed");
			expect(terminal.getViewport().join("\n")).not.toContain("CLICK_OUTPUT");
			await clickRow("read path=");
			expect(terminal.getViewport().join("\n")).toContain("CLICK_OUTPUT_0");
			expect(terminal.getViewport().join("\n")).not.toContain("CLICK_OUTPUT_59");
			expect(terminal.getViewport()[headerRow - 1]).toContain("Completed");
			await clickRow("read path=");
			expect(terminal.getViewport().join("\n")).not.toContain("CLICK_OUTPUT");
			expect(ui.getFocusedComponent()).toBe(editor);
		} finally {
			ui.stop();
		}
	});
});
