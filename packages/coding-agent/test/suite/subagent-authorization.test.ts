import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type JsonObject } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import subagentExtension from "../../examples/extensions/subagent/index.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult, type Harness } from "./harness.ts";

const mocks = vi.hoisted(() => ({ userDir: "/missing-user-agent-dir", spawn: vi.fn() }));

vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	CONFIG_DIR_NAME: ".pi",
	getAgentDir: () => mocks.userDir,
	getMarkdownTheme: () => ({}),
	parseFrontmatter: (content: string) => {
		const [, header, body] = content.split("---");
		return { frontmatter: JSON.parse(header), body: body.trim() };
	},
	withFileMutationQueue: async (_path: string, fn: () => Promise<unknown>) => fn(),
}));

describe("subagent invocation permissions", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		mocks.userDir = "/missing-user-agent-dir";
		mocks.spawn.mockReset();
	});

	function writeAgent(directory: string, name: string, options: Record<string, unknown> = {}): void {
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			join(directory, `${name}.md`),
			`---\n${JSON.stringify({ name, description: `Agent ${name}`, "user-invocable": true, ...options })}\n---\n`,
		);
	}

	function addAgent(harness: Harness, name: string, options: Record<string, unknown> = {}): void {
		writeAgent(join(harness.tempDir, "user-config", "agents"), name, options);
	}

	function addProjectAgent(harness: Harness, name: string, options: Record<string, unknown> = {}): void {
		writeAgent(join(harness.tempDir, ".pi", "agents"), name, options);
	}

	async function setup(options: { mode?: "json" | "tui"; trusted?: boolean } = {}): Promise<Harness> {
		const harness = await createHarness({ extensionFactories: [subagentExtension] });
		harnesses.push(harness);
		mocks.userDir = join(harness.tempDir, "user-config");
		harness.settingsManager.setProjectTrusted(options.trusted ?? true);
		await harness.session.bindExtensions({
			...(options.mode === "json" ? {} : { uiContext: createTestUiContext() }),
			mode: options.mode ?? "tui",
		});
		return harness;
	}

	async function delegate(harness: Harness, params: JsonObject): Promise<string> {
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("subagent", params), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("Delegate");
		return getMessageText(getToolResult(harness, "subagent"));
	}

	it("denies invocation without an active parent, even when the tool is available", async () => {
		const harness = await setup();
		addAgent(harness, "child");

		expect(await delegate(harness, { agent: "child", task: "Run" })).toContain("Select an active parent with /agent");
		expect(getToolResult(harness, "subagent").isError).toBe(true);
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("denies undeclared children and defaults to no children", async () => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"] });
		addAgent(harness, "child");
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "child", task: "Run" })).toContain('"child": not listed in agents');
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("rejects a child with disable-model-invocation even when it is allowed by name", async () => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["child"] });
		addAgent(harness, "child", { "disable-model-invocation": true });
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "child", task: "Run" })).toContain(
			'Agent "child" has disable-model-invocation: true.',
		);
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it.each(["tasks", "chain"])("rejects a mixed %s request before starting any child", async (mode) => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["allowed"] });
		addAgent(harness, "allowed");
		addAgent(harness, "forbidden");
		await harness.session.prompt("/agent parent");

		const entries = [
			{ agent: "allowed", task: "First" },
			{ agent: "forbidden", task: "Second" },
		];
		expect(await delegate(harness, { [mode]: entries })).toContain('"forbidden": not listed in agents');
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("allows an eligible hidden child with a wildcard; switching parents revokes its permission", async () => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["*"] });
		addAgent(harness, "restricted", { tools: ["subagent"], agents: [] });
		addAgent(harness, "child", { "user-invocable": false });
		mocks.spawn.mockImplementation(() => {
			const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
			proc.stdout = new EventEmitter();
			proc.stderr = new EventEmitter();
			queueMicrotask(() => proc.emit("close", 0));
			return proc;
		});
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "child", task: "Run" })).toBe("(no output)");
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		await harness.session.prompt("/agent restricted");
		expect(await delegate(harness, { agent: "child", task: "Run" })).toContain('"child": not listed in agents');
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		await harness.session.prompt("/agent off");
		expect(await delegate(harness, { agent: "child", task: "Run" })).toContain("Select an active parent with /agent");
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
	});

	it("finds project-local children by default when a user parent allows them", async () => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["scout"] });
		addProjectAgent(harness, "scout");
		mocks.spawn.mockImplementation(() => {
			const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
			proc.stdout = new EventEmitter();
			proc.stderr = new EventEmitter();
			queueMicrotask(() => proc.emit("close", 0));
			return proc;
		});
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "scout", task: "Explore" })).toBe("(no output)");
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
	});

	it("fails closed on project-local delegation without a confirmation UI", async () => {
		const harness = await setup({ mode: "json", trusted: false });
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["scout"] });
		addProjectAgent(harness, "scout");
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "scout", task: "Explore" })).toContain(
			"cannot run project-local agents without confirmation UI",
		);
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("rejects unknown agents even when the parent permits all", async () => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["*"] });
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "missing", task: "Run" })).toContain('Unknown agent: "missing"');
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it.each(["tasks", "chain"])("checks each task cwd's same-name child before starting %s", async (mode) => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["child"] });
		addAgent(harness, "child");
		const externalCwd = join(harness.tempDir, "external-project");
		writeAgent(join(externalCwd, ".pi", "agents"), "child", { "disable-model-invocation": true });
		await harness.session.prompt("/agent parent");

		expect(
			await delegate(harness, {
				[mode]: [
					{ agent: "child", task: "Eligible user child" },
					{ agent: "child", task: "Disabled project child", cwd: externalCwd },
				],
			}),
		).toContain('Agent "child" has disable-model-invocation: true.');
		expect(getToolResult(harness, "subagent").isError).toBe(true);
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	// #8261: trust in the session cwd must not authorize another project's agents.
	it("rejects an external project without confirmation UI even when the session is trusted", async () => {
		const harness = await setup({ mode: "json", trusted: true });
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["child"] });
		addProjectAgent(harness, "local");
		const externalCwd = join(harness.tempDir, "external-project");
		writeAgent(join(externalCwd, ".pi", "agents"), "child");
		await harness.session.prompt("/agent parent");

		expect(await delegate(harness, { agent: "child", task: "Run", cwd: externalCwd })).toContain(
			"cannot run project-local agents without confirmation UI",
		);
		expect(getToolResult(harness, "subagent").isError).toBe(true);
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("reads current parent permissions after its definition changes", async () => {
		const harness = await setup();
		addAgent(harness, "parent", { tools: ["subagent"], agents: ["child"] });
		addAgent(harness, "child");
		await harness.session.prompt("/agent parent");
		addAgent(harness, "parent", { tools: ["subagent"], agents: [] });

		expect(await delegate(harness, { agent: "child", task: "Run" })).toContain('"child": not listed in agents');
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
