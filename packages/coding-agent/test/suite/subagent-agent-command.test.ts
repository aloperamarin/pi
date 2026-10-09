import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, getCurrentSystemPrompt, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import subagentExtension from "../../examples/extensions/subagent/index.ts";
import { createHarness, createTestUiContext, getUserTexts, type Harness } from "./harness.ts";

const agentDirs = vi.hoisted(() => ({ user: "/missing-user-agent-dir" }));

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CONFIG_DIR_NAME: ".pi",
	getAgentDir: () => agentDirs.user,
	getMarkdownTheme: () => ({}),
	parseFrontmatter: (content: string) => {
		const [, header, body] = content.split("---");
		return { frontmatter: JSON.parse(header), body: body.trim() };
	},
	withFileMutationQueue: async (_path: string, fn: () => Promise<unknown>) => fn(),
}));

describe("/agent command", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		agentDirs.user = "/missing-user-agent-dir";
	});

	function addAgent(
		harness: Harness,
		name: string,
		options: Record<string, unknown> = {},
		scope: "project" | "user" = "project",
	): void {
		const directory = scope === "project" ? join(harness.tempDir, ".pi", "agents") : join(agentDirs.user, "agents");
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			join(directory, `${name}.md`),
			`---\n${JSON.stringify({ name, description: `Agent ${name}`, "user-invocable": true, ...options })}\n---\n\nInstructions for ${name}.\n`,
		);
	}

	it("activates a parent in the current session, switches profiles, then restores model and tools", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1" }, { id: "faux-2" }],
			extensionFactories: [subagentExtension],
		});
		harnesses.push(harness);
		addAgent(harness, "planner", { tools: ["read"], model: "faux-2" });
		addAgent(harness, "reviewer", { tools: ["bash"] });
		harness.settingsManager.setProjectTrusted(true);
		await harness.session.bindExtensions({ uiContext: createTestUiContext(), mode: "tui" });
		const initialTools = harness.session.getActiveToolNames();
		const initialModel = harness.session.model;
		const systemPrompts: string[] = [];
		harness.setResponses([
			...Array.from({ length: 4 }, () => (context: TranscriptContext) => {
				systemPrompts.push(getCurrentSystemPrompt(context.messages));
				return fauxAssistantMessage("done");
			}),
		]);

		await harness.session.prompt("before selection");
		await harness.session.prompt("/agent --project planner");
		expect(harness.session.model?.id).toBe("faux-2");
		expect(harness.session.getActiveToolNames()).toEqual(["read"]);
		await harness.session.prompt("plan");
		await harness.session.prompt("/agent --project reviewer");
		expect(harness.session.model?.id).toBe(initialModel?.id);
		expect(harness.session.getActiveToolNames()).toEqual(["bash"]);
		await harness.session.prompt("review");
		await harness.session.prompt("/agent off");
		expect(harness.session.model?.id).toBe(initialModel?.id);
		expect(harness.session.getActiveToolNames()).toEqual(initialTools);
		await harness.session.prompt("after selection");

		expect(systemPrompts[0]).not.toContain("Instructions for planner.");
		expect(systemPrompts[1]).toContain("Instructions for planner.");
		expect(systemPrompts[2]).toContain("Instructions for reviewer.");
		expect(systemPrompts[2]).not.toContain("Instructions for planner.");
		expect(systemPrompts[3]).not.toContain("Instructions for reviewer.");
		expect(harness.session.messages.filter((message) => message.role === "user")).toHaveLength(4);
	});

	it("finds user-invocable agents in both scopes and hides non-invocable agents", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		harnesses.push(harness);
		agentDirs.user = join(harness.tempDir, "user-config");
		addAgent(harness, "parent", { tools: ["read"] }, "user");
		addAgent(harness, "private", { "user-invocable": false }, "user");
		addAgent(harness, "project-parent", { tools: ["bash"], "user-invocable": true });
		harness.settingsManager.setProjectTrusted(true);
		const notify = vi.fn();
		await harness.session.bindExtensions({ uiContext: createTestUiContext({ notify }), mode: "tui" });

		await harness.session.prompt("/agent");
		expect(notify).toHaveBeenCalledWith(
			"Active agent: none. Available agents: parent (user), project-parent (project).",
			"info",
		);
		await harness.session.prompt("/agent parent");
		expect(harness.session.getActiveToolNames()).toEqual(["read"]);
		await harness.session.prompt("/agent off");
		await harness.session.prompt("/agent project-parent");
		expect(harness.session.getActiveToolNames()).toEqual(["bash"]);
		await harness.session.prompt("/agent off");
	});

	it("activates an agent without executing text from the same submission", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		harnesses.push(harness);
		agentDirs.user = join(harness.tempDir, "user-config");
		addAgent(harness, "orchestrator", { tools: ["read", "subagent"] }, "user");
		await harness.session.bindExtensions({ uiContext: createTestUiContext(), mode: "tui" });
		const initialTools = harness.session.getActiveToolNames();
		let systemPrompt = "";
		harness.setResponses([
			(context) => {
				systemPrompt = getCurrentSystemPrompt(context.messages);
				return fauxAssistantMessage("plan ready");
			},
		]);

		const instruction = "Crea un plan para revisar la estructura de este proyecto\nSin modificar archivos.";
		await harness.session.prompt(`/agent orchestrator\n${instruction}`);
		expect(getUserTexts(harness)).toEqual([]);
		expect(systemPrompt).toBe("");
		expect(harness.session.getActiveToolNames()).toEqual(initialTools);

		await harness.session.prompt("/agent orchestrator");
		expect(harness.session.getActiveToolNames()).toEqual(["read", "subagent"]);
		await harness.session.prompt(instruction);
		await vi.waitFor(() => expect(getUserTexts(harness)).toEqual([instruction]));
		await harness.session.waitForIdle();
		expect(systemPrompt).toContain("Instructions for orchestrator.");
	});

	it("does not activate hidden, unknown, or invalid agents", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		harnesses.push(harness);
		addAgent(harness, "hidden", { "user-invocable": false });
		addAgent(harness, "bad-tools", { tools: ["missing-tool"] });
		addAgent(harness, "bad-model", { model: "missing-model" });
		addAgent(harness, "default-hidden", { "user-invocable": undefined });
		harness.settingsManager.setProjectTrusted(true);
		const notify = vi.fn();
		await harness.session.bindExtensions({ uiContext: createTestUiContext({ notify }), mode: "tui" });
		const originalTools = harness.session.getActiveToolNames();

		for (const name of ["hidden", "default-hidden", "unknown", "bad-tools", "bad-model"]) {
			await harness.session.prompt(`/agent --project ${name}`);
		}
		await harness.session.prompt("/agent");
		expect(harness.session.getActiveToolNames()).toEqual(originalTools);
		expect(notify.mock.calls.map(([text]) => text)).toEqual(
			expect.arrayContaining([
				"Active agent: none. Available agents: bad-model (project), bad-tools (project).",
				'Agent "hidden" is not available for user invocation (project scope).',
				'Agent "default-hidden" is not available for user invocation (project scope).',
				'Agent "unknown" is not available for user invocation (project scope).',
				'Agent "bad-tools" has unavailable tools: missing-tool.',
				'Model "missing-model" is unavailable for agent "bad-model".',
			]),
		);
	});

	it("requires confirmation before activating an untrusted project agent", async () => {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		harnesses.push(harness);
		addAgent(harness, "planner");
		harness.settingsManager.setProjectTrusted(false);
		const confirm = vi.fn(async () => false);
		const notify = vi.fn();
		await harness.session.bindExtensions({ uiContext: createTestUiContext({ confirm, notify }), mode: "tui" });

		await harness.session.prompt("/agent planner\nDo not run this task");
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(getUserTexts(harness)).toEqual([]);
		expect(notify).not.toHaveBeenCalledWith(expect.stringContaining("activated"), "info");
	});
});
