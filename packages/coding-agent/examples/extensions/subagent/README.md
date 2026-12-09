# Subagent Example

Delegate tasks to specialized agents with isolated context windows.

## Features

- **Active parent agent**: `/agent <name>` applies an agent to the current session without creating a new session or losing history.
- **Controlled delegation**: a parent can invoke only the children listed in `agents`, or every eligible agent with `agents: ['*']`.
- **Nested delegation**: each child uses its own `agents` list; the parent permissions are not inherited.
- **Isolated context**: each subagent runs in a separate `pi` process.
- **Single, parallel, and chained execution** with streaming output from all active tasks.
- **Usage tracking**: turns, tokens, cost, and context usage inside each subagent result.
- **Markdown rendering** in expanded results, and cancellation support.
- **Project trust checks** before running project-local agents.
- **Maximum nesting depth**: three subagent processes.

## Structure

```text
subagent/
├── README.md            # This file
├── index.ts             # The extension entry point
├── agents.ts            # Agent discovery and frontmatter parsing
├── agents/              # Sample agent definitions
│   ├── orchestrator.md  # User-invocable parent agent
│   ├── scout.md         # Fast recon, returns compressed context
│   ├── planner.md       # Creates implementation plans
│   ├── reviewer.md      # Code review
│   └── worker.md        # General-purpose implementation agent
└── prompts/             # Workflow presets (prompt templates)
    ├── implement.md
    ├── scout-and-plan.md
    └── implement-and-review.md
```

## Installation

From the repository root, symlink the extension and its agent definitions:

```bash
mkdir -p ~/.pi/agent/extensions/subagent
ln -sf "$(pwd)/packages/coding-agent/examples/extensions/subagent/index.ts" \
  ~/.pi/agent/extensions/subagent/index.ts
ln -sf "$(pwd)/packages/coding-agent/examples/extensions/subagent/agents.ts" \
  ~/.pi/agent/extensions/subagent/agents.ts

mkdir -p ~/.pi/agent/agents
for f in packages/coding-agent/examples/extensions/subagent/agents/*.md; do
  ln -sf "$(pwd)/$f" ~/.pi/agent/agents/$(basename "$f")
done

mkdir -p ~/.pi/agent/prompts
for f in packages/coding-agent/examples/extensions/subagent/prompts/*.md; do
  ln -sf "$(pwd)/$f" ~/.pi/agent/prompts/$(basename "$f")
done
```

Start a new Pi session after installing the extension.

## Agent locations and trust

Only Pi's current locations are supported:

- `~/.pi/agent/agents/*.md` — user agents.
- `.pi/agents/*.md` — project agents.

Subagent delegation searches both locations by default. Set `agentScope: "user"` or `agentScope: "project"` to restrict it to one. Project agents in untrusted projects require confirmation before execution.

This extension does not read `.github/agents`, `.agent.md`, `~/.copilot/agents`, or other Copilot locations.

The tool prompts for confirmation before running project-local agents unless the session trust context reports trusted and the agents come from that session project's `.pi/agents` directory. Agents loaded from another task `cwd` still require confirmation. Without a confirmation UI, untrusted agents are rejected. Set `confirmProjectAgents: false` to disable confirmation.

Project-local agents are repository-controlled prompts. When the project is not trusted, Pi asks for confirmation before activating or running them. Do not disable that confirmation for untrusted repositories.

## Activate a parent agent

`/agent` lists user-invocable agents from both user and project locations. Select one with:

```text
/agent orchestrator
```

To filter the list or select explicitly within one location, use:

```text
/agent --user orchestrator
/agent --project orchestrator
```

Selecting a project agent still requires project trust or explicit confirmation.

Submit `/agent orchestrator` by itself, then send the task in a separate message:

```text
/agent orchestrator
```

The command only selects the agent. The task must be sent after the activation succeeds.

The command changes the active instructions, model, and tools in the current session. It does not replace the session history. Restore the previous model and tools with:

```text
/agent off
```

Agents are hidden from `/agent` by default. Set `user-invocable: true` to make one selectable. This only controls direct user selection; an agent with `user-invocable: false` can still be used as a child when its parent allows it.

## Output Display

**Collapsed view** (default):
- Status icon (✓/✗/⏳) and agent name
- Last 5-10 items (tool calls and text)
- Usage stats: `3 turns ↑input ↓output RcacheRead WcacheWrite $cost ctx:contextTokens model`

**Expanded view** (Ctrl+O):
- Full task text
- All tool calls with formatted arguments
- Final output rendered as Markdown
- Per-task usage (for chain/parallel)

**Parallel mode streaming**:
- Shows all tasks with live status (⏳ running, ✓ done, ✗ failed)
- Updates as each task makes progress
- Distinguishes pending, running, completed, failed, and aborted tasks
- Returns each completed task summary to the parent model with its own 50 KB limit
- Returns failure diagnostics from stderr/error messages when a child exits before producing output

**Tool call formatting** (mimics built-in tools):
- `$ command` for bash
- `read ~/path:1-10` for read
- `grep /pattern/ in ~/path` for grep
- etc.

## Agent Definitions

Agent files use YAML frontmatter followed by Markdown instructions:

```markdown
---
name: orchestrator
description: Coordinates research and implementation
user-invocable: true
tools: [read, subagent]
agents: [scout, planner, worker]
---

Coordinate the task by delegating research and implementation to the allowed agents.
```

Supported fields in this extension:

| Field | Meaning |
|---|---|
| `name` | Agent identifier used by `/agent` and `subagent`. |
| `description` | Description shown in agent lists and diagnostics. |
| `tools` | Tools active for this agent. Include `subagent` to delegate. |
| `model` | Optional model. Use `provider/model` or an unqualified model id when unique. |
| `agents` | Allowed child names. Missing or `[]` means no children; `['*']` allows every eligible discovered agent. |
| `user-invocable` | Whether `/agent` can select this agent. Defaults to `false`; set it to `true` to make the agent selectable. |
| `disable-model-invocation` | Whether another agent may select it as a child. Defaults to `false`. |

`agents` is an enforced permission, not only an instruction in the prompt. Every requested child is checked before any process starts. A child with `disable-model-invocation: true` is rejected even when its name is listed or the parent uses `['*']`.

## Parent and child example

`orchestrator.md` is a user-invocable parent:

```yaml
---
name: orchestrator
description: Coordinates the standard research and implementation workflow
user-invocable: true
tools: [read, subagent]
agents: [scout, planner, worker]
---
```

A child can delegate further by declaring `subagent` and its own child list:

```yaml
---
name: worker
description: Implements changes and can request a review
user-invocable: true
tools: [read, bash, edit, write, subagent]
agents: [reviewer]
---
```

The worker cannot invoke `scout` unless it adds `scout` to its own list. A child process receives its identity automatically; users do not need to pass internal context flags.

## Delegation modes

After activating a parent, the model can call the `subagent` tool.

### Single

```json
{"agent":"scout","task":"Find all authentication code"}
```

### Parallel

```json
{"tasks":[
  {"agent":"scout","task":"Inspect the model layer"},
  {"agent":"scout","task":"Inspect the provider layer"}
]}
```

Maximum: 8 tasks, with 4 running concurrently.

### Chain

```json
{"chain":[
  {"agent":"scout","task":"Investigate the problem"},
  {"agent":"planner","task":"Create a plan from this report:\n{previous}"},
  {"agent":"worker","task":"Implement this plan:\n{previous}"}
]}
```

All chain and parallel destinations are authorized before the first child starts. `{previous}` contains the previous child output in a chain.

## Workflow prompts

The included prompts require an active parent with the necessary permissions. For the sample definitions:

```text
/agent orchestrator
/implement Add Redis caching to the session store
```

Available workflows:

| Prompt | Flow |
|---|---|
| `/implement <query>` | `scout → planner → worker` |
| `/scout-and-plan <query>` | `scout → planner` |
| `/implement-and-review <query>` | `worker → reviewer → worker` |

## Security and cancellation

The extension starts children with a separate context window and passes the selected child identity to the child process. Filesystem state is still shared, so parallel agents must not edit the same files without coordination.

- **Exit code != 0 or signal termination**: Tool returns an error with preserved stderr/output
- **Spawn errors**: Tool returns the spawn diagnostic
- **stopReason "error"**: LLM error is propagated with its error message
- **Abort**: Ctrl+C sends SIGTERM, escalates to SIGKILL after five seconds if needed, and preserves partial details/usage
- **Chain mode**: Stops at the first failing step and reports which step failed

Project agents retain Pi's trust confirmation. Cancelling the parent sends `SIGTERM` to the active child and escalates to `SIGKILL` after five seconds if it does not exit. Nested delegation stops at depth three.

## Output and limitations

- Collapsed output shows status, recent tool calls, and usage. Press `Ctrl+O` to expand.
- The extension does not implement Copilot handoffs, hooks, MCP server declarations, or Copilot agent file locations.
- Output truncated to last 10 items in collapsed view (expand to see all)
- Single and chain output is capped at 50 KB/2,000 lines; full results remain in tool details
- Parallel output keeps a separate 50 KB budget per task, allowing up to roughly 400 KB across eight tasks
- Child usage is displayed in tool details but is not added to the calling session's usage totals
- Agents are snapshotted from each task's effective cwd when the tool invocation starts; relative task cwd values resolve from the session cwd
- Parallel mode limited to 8 tasks, 4 concurrent
