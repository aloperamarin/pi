import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type JsonObject } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import subagentExtension from "../../examples/extensions/subagent/index.ts";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult, type Harness } from "./harness.ts";

const mocks = vi.hoisted(() => ({
	userDir: "/missing-user-agent-dir",
	spawn: vi.fn<(command: string, args: string[], options: { cwd?: string }) => EventEmitter>(),
}));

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

describe("nested subagents", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		mocks.userDir = "/missing-user-agent-dir";
		mocks.spawn.mockReset();
	});

	function addAgent(name: string, options: Record<string, unknown> = {}): void {
		const directory = join(mocks.userDir, "agents");
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			join(directory, `${name}.md`),
			`---\n${JSON.stringify({ name, description: `Agent ${name}`, "user-invocable": true, ...options })}\n---\n\nInstructions for ${name}.\n`,
		);
	}

	async function setup(context?: string): Promise<Harness> {
		const extension =
			context === undefined
				? subagentExtension
				: (pi: ExtensionAPI) =>
						subagentExtension(
							new Proxy(pi, {
								get(target, property, receiver) {
									if (property === "getFlag") {
										return (name: string) => (name === "subagent-context" ? context : target.getFlag(name));
									}
									return Reflect.get(target, property, receiver);
								},
							}),
						);
		const harness = await createHarness({ extensionFactories: [extension] });
		harnesses.push(harness);
		if (mocks.userDir === "/missing-user-agent-dir") mocks.userDir = join(harness.tempDir, "user-config");
		await harness.session.bindExtensions({ uiContext: createTestUiContext(), mode: "tui" });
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

	function lastChildContext(): { name: string; source: string; filePath: string; depth: number } {
		const args = mocks.spawn.mock.lastCall?.[1];
		if (!args) throw new Error("Expected a spawned subagent");
		const index = args.indexOf("--subagent-context");
		if (index < 0) throw new Error("Expected child context flag");
		return JSON.parse(args[index + 1]);
	}

	it("loads each child's identity and applies its own allowlist, not the grandparent's", async () => {
		const root = await setup();
		addAgent("parent", { tools: ["subagent"], agents: ["child", "other"] });
		addAgent("child", { tools: ["subagent"], agents: ["leaf"], "user-invocable": false });
		addAgent("other");
		addAgent("leaf");
		mocks.spawn.mockImplementation(() => {
			const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
			queueMicrotask(() => proc.emit("close", 0));
			return proc;
		});
		await root.session.prompt("/agent parent");
		expect(await delegate(root, { agent: "child", task: "Run" })).toBe("(no output)");
		const childContext = lastChildContext();
		expect(childContext).toMatchObject({ name: "child", source: "user", depth: 1 });
		expect(childContext.filePath).toBe(join(mocks.userDir, "agents", "child.md"));
		const args = mocks.spawn.mock.lastCall?.[1] ?? [];
		expect(args).toContain("--extension");

		const child = await setup(JSON.stringify(childContext));
		expect(await delegate(child, { agent: "other", task: "Not yours" })).toContain('"other": not listed in agents');
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		expect(await delegate(child, { agent: "leaf", task: "Allowed" })).toBe("(no output)");
		expect(lastChildContext()).toMatchObject({ name: "leaf", depth: 2 });
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
	});

	it("limits self-referential agents to three levels", async () => {
		const root = await setup();
		addAgent("parent", { tools: ["subagent"], agents: ["*"] });
		mocks.spawn.mockImplementation(() => {
			const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
			queueMicrotask(() => proc.emit("close", 0));
			return proc;
		});
		await root.session.prompt("/agent parent");
		let current = root;
		for (let depth = 1; depth <= 3; depth++) {
			expect(await delegate(current, { agent: "parent", task: "Again" })).toBe("(no output)");
			const context = lastChildContext();
			expect(context.depth).toBe(depth);
			current = await setup(JSON.stringify(context));
		}
		expect(await delegate(current, { agent: "parent", task: "Too deep" })).toContain(
			"Maximum subagent depth (3) reached",
		);
		expect(mocks.spawn).toHaveBeenCalledTimes(3);
	});

	it("fails closed when the child context does not match its discovered definition", async () => {
		await setup();
		addAgent("parent", { tools: ["subagent"], agents: ["child"] });
		addAgent("child", { tools: ["subagent"], agents: ["*"] });
		const child = await setup(
			JSON.stringify({
				name: "child",
				source: "user",
				filePath: "/unrelated/child.md",
				depth: 1,
			}),
		);
		expect(await delegate(child, { agent: "parent", task: "Run" })).toContain("Select an active parent with /agent");
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("forwards cancellation to the child process", async () => {
		const root = await setup();
		addAgent("parent", { tools: ["subagent"], agents: ["child"] });
		addAgent("child");
		await root.session.prompt("/agent parent");
		let notifySpawned: (() => void) | undefined;
		const spawned = new Promise<void>((resolve) => {
			notifySpawned = resolve;
		});
		const kill = vi.fn(() => true);
		mocks.spawn.mockImplementation(() => {
			const proc = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				exitCode: null,
				signalCode: null,
				kill,
			});
			kill.mockImplementation(() => {
				queueMicrotask(() => proc.emit("close", null));
				return true;
			});
			notifySpawned?.();
			return proc;
		});
		root.setResponses([
			fauxAssistantMessage(fauxToolCall("subagent", { agent: "child", task: "Run" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		const running = root.session.prompt("Delegate");
		await spawned;
		await root.session.abort();
		await running;
		expect(kill).toHaveBeenCalledWith("SIGTERM");
	});
});
