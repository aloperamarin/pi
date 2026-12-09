import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Container, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentSessionEvent } from "../../src/core/agent-session.ts";
import type { MarkdownTransformer } from "../../src/core/extensions/types.ts";
import type { AgentActivityComponent } from "../../src/modes/interactive/components/agent-activity.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../src/utils/ansi.ts";
import { createHarness, type Harness, type HarnessOptions } from "./harness.ts";

interface ActivityTestMode {
	chatContainer: Container;
	activity: AgentActivityComponent | undefined;
	pendingTools: Map<string, unknown>;
	handleEvent(event: AgentSessionEvent): Promise<void>;
	renderInitialMessages(): void;
	setToolsExpanded(expanded: boolean): void;
}

function createMode(harness: Harness): ActivityTestMode {
	const mode: ActivityTestMode = Object.create(InteractiveMode.prototype);
	Object.assign(mode, {
		runtimeHost: { session: harness.session },
		isInitialized: true,
		chatContainer: new Container(),
		loadedResourcesContainer: new Container(),
		pendingMessagesContainer: new Container(),
		pendingBashComponents: [],
		pendingTools: new Map(),
		compactionQueuedMessages: [],
		entriesRenderedByBoundaryCompaction: new Set(),
		footer: { invalidate: vi.fn() },
		programStatus: { handleEvent: vi.fn() },
		ui: { requestRender: vi.fn() } as unknown as TUI,
		editor: { addToHistory: vi.fn() },
		defaultEditor: {},
		toolOutputExpanded: false,
		hideThinkingBlock: false,
		outputPad: 1,
		hiddenThinkingLabel: "Thinking...",
		workingVisible: false,
		clearStatusIndicator: vi.fn(),
		showStatusIndicator: (indicator: { dispose(): void }) => indicator.dispose(),
		getMarkdownTransformers: () => [],
		getRegisteredToolDefinition: () => undefined,
		maybeSuggestBugReport: vi.fn(),
		maybeShowInstallChangeWarning: vi.fn(),
		updateEditorBorderColor: vi.fn(),
	});
	return mode;
}

function output(mode: ActivityTestMode): string {
	return stripAnsi(mode.chatContainer.render(120).join("\n"));
}

describe("Interactive agent activity", () => {
	const harnesses: Harness[] = [];
	beforeEach(() => initTheme("dark"));
	afterEach(() => {
		while (harnesses.length) harnesses.pop()?.cleanup();
	});

	async function setup(
		onTool?: () => void,
		extensionFactories?: HarnessOptions["extensionFactories"],
	): Promise<{ harness: Harness; mode: ActivityTestMode }> {
		const echo: AgentTool = {
			name: "echo",
			label: "Echo",
			description: "Echo a value",
			parameters: Type.Object({}),
			execute: async () => {
				onTool?.();
				return { content: [{ type: "text", text: "TOOL_OUTPUT" }], details: undefined };
			},
		};
		const harness = await createHarness({
			tools: [echo],
			initialActiveToolNames: ["echo"],
			extensionFactories,
			settings: {
				notices: { cacheMisses: false },
				terminal: { showTerminalProgress: false },
				retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 },
			},
		});
		harnesses.push(harness);
		const mode = createMode(harness);
		harness.session.subscribe((event) => mode.handleEvent(event));
		return { harness, mode };
	}

	test("shows streamed work, collapses it on settlement and reconstructs the same groups from saved messages", async () => {
		const duringTools: string[] = [];
		const { harness, mode } = await setup(() => duringTools.push(output(mode)));
		harness.setResponses([
			fauxAssistantMessage(
				[
					{ type: "thinking", thinking: "FIRST_THOUGHT" },
					{ type: "text", text: "INTERMEDIATE_TEXT" },
					fauxToolCall("echo", {}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([
				{ type: "thinking", thinking: "FINAL_THOUGHT" },
				{ type: "text", text: "FINAL_ANSWER" },
			]),
			fauxAssistantMessage([fauxToolCall("echo", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("SECOND_ANSWER"),
		]);
		await harness.session.prompt("FIRST_USER_PROMPT");
		expect(duringTools[0]).toContain("FIRST_THOUGHT");
		expect(duringTools[0]).toContain("INTERMEDIATE_TEXT");
		expect(output(mode)).toContain("FIRST_USER_PROMPT");
		expect(output(mode)).toContain("FINAL_ANSWER");
		expect(output(mode)).not.toContain("THOUGHT");
		expect(output(mode)).not.toContain("TOOL_OUTPUT");
		expect(output(mode)).not.toContain("INTERMEDIATE_TEXT");
		expect(mode.pendingTools.size).toBe(0);
		expect(mode.activity).toBeUndefined();

		await harness.session.prompt("SECOND_USER_PROMPT");
		expect(output(mode).match(/Completed/g)).toHaveLength(2);
		expect(output(mode)).toContain("SECOND_ANSWER");
		const messages = JSON.stringify(harness.session.messages);
		mode.chatContainer.clear();
		mode.renderInitialMessages();
		expect(output(mode).match(/Completed/g)).toHaveLength(2);
		expect(output(mode)).toContain("FINAL_ANSWER");
		expect(output(mode)).toContain("SECOND_ANSWER");
		expect(output(mode)).not.toContain("TOOL_OUTPUT");
		expect(output(mode)).not.toContain("THOUGHT");
		expect(output(mode)).not.toContain("INTERMEDIATE_TEXT");
		mode.setToolsExpanded(true);
		expect(output(mode)).toContain("TOOL_OUTPUT");
		expect(output(mode)).toContain("FINAL_THOUGHT");
		expect(output(mode)).toContain("INTERMEDIATE_TEXT");
		expect(JSON.stringify(harness.session.messages)).toBe(messages);
	});

	test("preserves saved message metadata when separating the final answer from activity", async () => {
		const { harness, mode } = await setup();
		harness.setResponses([
			fauxAssistantMessage([
				{ type: "thinking", thinking: "REASONING" },
				{ type: "text", text: "FINAL_ANSWER" },
			]),
		]);
		await harness.session.prompt("PROMPT");
		const entry = harness.sessionManager
			.getEntries()
			.find((item) => item.type === "message" && item.message.role === "assistant");
		if (!entry) throw new Error("Missing assistant entry");
		const transform: MarkdownTransformer = (markdown, context) => {
			expect(context.messageId).toBe(entry.id);
			expect(context.timestamp).toBe(entry.timestamp);
			return markdown;
		};
		Object.assign(mode, { getMarkdownTransformers: () => [transform] });
		mode.chatContainer.clear();
		mode.renderInitialMessages();
		expect(output(mode)).toContain("FINAL_ANSWER");
		mode.setToolsExpanded(true);
		expect(output(mode)).toContain("REASONING");
	});

	test("keeps steering prompts outside activity and does not hide an intermediate plain response", async () => {
		let steer: () => void = () => {};
		const { harness, mode } = await setup(() => steer());
		steer = () => {
			void harness.session.steer("STEERING_PROMPT");
		};
		harness.setResponses([
			fauxAssistantMessage([{ type: "text", text: "BEFORE_STEERING" }, fauxToolCall("echo", {})], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("AFTER_STEERING"),
		]);
		await harness.session.prompt("ORIGINAL_PROMPT");
		expect(output(mode)).toContain("ORIGINAL_PROMPT");
		expect(output(mode)).toContain("STEERING_PROMPT");
		expect(output(mode)).toContain("AFTER_STEERING");
		expect(output(mode)).not.toContain("BEFORE_STEERING");
		expect(output(mode)).not.toContain("TOOL_OUTPUT");
	});

	test("collapses an aborted tool run and leaves the interruption visible", async () => {
		let abort = () => {};
		const { harness, mode } = await setup(() => abort());
		abort = () => {
			void harness.session.abort();
		};
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("echo", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("MUST_NOT_RUN"),
		]);
		await harness.session.prompt("PROMPT");
		expect(output(mode)).toContain("Interrupted");
		expect(output(mode)).toContain("Operation aborted");
		expect(output(mode)).not.toContain("TOOL_OUTPUT");
		expect(output(mode)).not.toContain("MUST_NOT_RUN");
		expect(mode.activity).toBeUndefined();
	});

	test("keeps a transient provider failure inside the same activity group while retrying", async () => {
		const { harness, mode } = await setup();
		harness.setResponses([
			fauxAssistantMessage([], { stopReason: "error", errorMessage: "429 rate limit exceeded" }),
			fauxAssistantMessage("RETRY_SUCCEEDED"),
		]);
		await harness.session.prompt("PROMPT");
		expect(harness.eventsOfType("auto_retry_start")).toHaveLength(1);
		expect(output(mode)).toContain("RETRY_SUCCEEDED");
		expect(output(mode)).not.toContain("429 rate limit");
		expect(output(mode).match(/Completed/g)).toHaveLength(1);
		mode.setToolsExpanded(true);
		expect(output(mode)).toContain("429 rate limit exceeded");
	});

	test("keeps automatic continuation in the same group until the intervention settles", async () => {
		let continued = false;
		const { harness, mode } = await setup(undefined, [
			(pi) => {
				pi.on("agent_before_settle", () => {
					if (!continued) {
						continued = true;
						return {
							entries: [
								{ type: "custom_message", customType: "continuation", content: "Continue", display: false },
							],
							continue: true,
						};
					}
				});
			},
		]);
		await harness.session.bindExtensions({});
		harness.setResponses([fauxAssistantMessage("INTERMEDIATE_RESPONSE"), fauxAssistantMessage("FINAL_RESPONSE")]);
		harness.session.subscribe((event) => {
			if (event.type === "agent_end") expect(mode.activity).toBeDefined();
		});
		await harness.session.prompt("PROMPT");
		expect(mode.activity).toBeUndefined();
		expect(output(mode)).toContain("FINAL_RESPONSE");
		expect(output(mode)).not.toContain("INTERMEDIATE_RESPONSE");
		expect(output(mode).match(/Completed/g)).toHaveLength(1);
		mode.setToolsExpanded(true);
		expect(output(mode)).toContain("INTERMEDIATE_RESPONSE");
	});
});
