import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverAgents } from "../examples/extensions/subagent/agents.ts";

vi.mock("@earendil-works/pi-coding-agent", () => ({
	CONFIG_DIR_NAME: ".pi",
	getAgentDir: () => "/missing-user-agent-dir",
	parseFrontmatter: (content: string) => {
		const [, header, body] = content.split("---");
		return { frontmatter: JSON.parse(header), body: body.trim() };
	},
}));

describe("subagent agent definitions", () => {
	let cwd: string;
	let agentsDir: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-subagent-agents-"));
		agentsDir = join(cwd, ".pi", "agents");
		mkdirSync(agentsDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	function writeAgent(name: string, frontmatter: Record<string, unknown> = {}): void {
		writeFileSync(
			join(agentsDir, `${name}.md`),
			`---\n${JSON.stringify({ name, description: `Test ${name}`, ...frontmatter })}\n---\n\nInstructions for ${name}.\n`,
		);
	}

	it("defaults to no allowed children, hidden user invocation, and model invocation enabled", () => {
		writeAgent("parent", { tools: ["read", "subagent"], model: "provider/model" });
		const { agents } = discoverAgents(cwd, "project");

		expect(agents).toMatchObject([
			{
				name: "parent",
				tools: ["read", "subagent"],
				model: "provider/model",
				agents: [],
				userInvocable: false,
				disableModelInvocation: false,
				systemPrompt: "Instructions for parent.",
				source: "project",
			},
		]);
	});

	it("reads explicit child names, wildcard, and boolean flags", () => {
		writeAgent("parent", {
			agents: ["researcher", "implementer", "researcher"],
			"user-invocable": false,
			"disable-model-invocation": true,
		});
		writeAgent("wildcard", { agents: ["*"], "user-invocable": true, "disable-model-invocation": false });
		writeAgent("none", { agents: [] });
		const { agents } = discoverAgents(cwd, "project");

		expect(agents.find((agent) => agent.name === "parent")).toMatchObject({
			agents: ["researcher", "implementer"],
			userInvocable: false,
			disableModelInvocation: true,
		});
		expect(agents.find((agent) => agent.name === "wildcard")).toMatchObject({
			agents: ["*"],
			userInvocable: true,
			disableModelInvocation: false,
		});
		expect(agents.find((agent) => agent.name === "none")?.agents).toEqual([]);
	});

	it("fails closed for malformed permissions", () => {
		writeAgent("string-list", {
			agents: "researcher",
			"user-invocable": "true",
			"disable-model-invocation": "false",
		});
		writeAgent("mixed-list", { agents: ["*", 42], "user-invocable": 1, "disable-model-invocation": 0 });
		const { agents } = discoverAgents(cwd, "project");

		for (const agent of agents) {
			expect(agent.agents).toEqual([]);
			expect(agent.userInvocable).toBe(false);
			expect(agent.disableModelInvocation).toBe(true);
		}
	});
});
