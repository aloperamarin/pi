import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type Component,
	Container,
	MouseRegion,
	Spacer,
	type TuiMouseEvent,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";
import type { AssistantMessageComponent } from "./assistant-message.ts";
import type { ToolExecutionComponent } from "./tool-execution.ts";

function createDisclosureHeader(getLabel: () => string, getPadding: () => number, toggle: () => void): Component {
	return new MouseRegion(
		{
			render: (width) => [
				truncateToWidth(" ".repeat(Math.min(getPadding(), Math.max(0, width - 1))) + getLabel(), width),
			],
			invalidate: () => {},
		},
		(event) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			toggle();
			return { handled: true };
		},
	);
}

/** A completed tool has a one-line disclosure independent of its renderer's output preview. */
class ActivityToolComponent extends Container {
	readonly tool: ToolExecutionComponent;
	private finished = false;
	private expanded = true;
	private getPadding: () => number;
	private onDisclosureToggle: () => void;

	constructor(tool: ToolExecutionComponent, getPadding: () => number, onDisclosureToggle: () => void) {
		super();
		this.tool = tool;
		this.getPadding = getPadding;
		this.onDisclosureToggle = onDisclosureToggle;
		tool.setExpanded(true);
		this.addChild(tool);
	}

	finish(): void {
		this.finished = true;
		this.setExpanded(false);
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.tool.setExpanded(expanded);
		this.clear();
		if (this.finished) {
			this.addChild(new Spacer(1));
			this.addChild(
				createDisclosureHeader(
					() => `${theme.fg("muted", this.expanded ? "▾" : "▸")} ${this.tool.getSummary()}`,
					this.getPadding,
					() => {
						this.onDisclosureToggle();
						this.setExpanded(!this.expanded);
					},
				),
			);
		}
		if (!this.finished || expanded) this.addChild(this.tool);
	}

	override invalidate(): void {
		super.invalidate();
		if (this.finished && !this.expanded) this.tool.invalidate();
	}
}

/** One user intervention's visual activity. It never changes the underlying transcript. */
export class AgentActivityComponent implements Component {
	private layout = new Container();
	private activity = new Container();
	private assistants = new Map<AssistantMessageComponent, AssistantMessage>();
	private tools: ActivityToolComponent[] = [];
	private createAssistant: (message: AssistantMessage, source: AssistantMessageComponent) => AssistantMessageComponent;
	private answer: AssistantMessageComponent | undefined;
	private startedAt: number | undefined;
	private durationMs: number | undefined;
	private finished = false;
	private expanded = true;
	private outputPad: number;
	private outcome: AssistantMessage["stopReason"] | undefined;
	private onDisclosureToggle: (() => void) | undefined;

	constructor(
		createAssistant: (message: AssistantMessage, source: AssistantMessageComponent) => AssistantMessageComponent,
		startedAt?: number,
		outputPad = 1,
		onDisclosureToggle?: () => void,
	) {
		this.createAssistant = createAssistant;
		this.onDisclosureToggle = onDisclosureToggle;
		this.startedAt = startedAt;
		this.outputPad = outputPad;
		this.layout.addChild(this.activity);
	}

	addAssistant(component: AssistantMessageComponent, message: AssistantMessage): void {
		component.setSemanticZones(false);
		this.assistants.set(component, message);
		this.activity.addChild(component);
	}

	addEntry(component: Component, before?: Component): void {
		const index = before ? this.activity.children.indexOf(before) : -1;
		if (index >= 0) this.activity.children.splice(index, 0, component);
		else this.activity.addChild(component);
	}

	updateAssistant(component: AssistantMessageComponent, message: AssistantMessage): void {
		this.assistants.set(component, message);
	}

	removeAssistant(component: AssistantMessageComponent): void {
		this.assistants.delete(component);
		this.activity.removeChild(component);
	}

	addTool(tool: ToolExecutionComponent): void {
		const entry = new ActivityToolComponent(
			tool,
			() => this.outputPad,
			() => this.onDisclosureToggle?.(),
		);
		this.tools.push(entry);
		this.activity.addChild(entry);
	}

	/** Finish once, retaining reasoning in activity and moving only the final response outside it. */
	finish(aborted = false): void {
		if (this.finished) return;
		this.finished = true;
		this.durationMs = this.startedAt === undefined ? undefined : Math.max(0, Date.now() - this.startedAt);
		const last = [...this.assistants.entries()].at(-1);
		if (last) {
			const [component, original] = last;
			const message: AssistantMessage = aborted ? { ...original, stopReason: "aborted" } : original;
			this.outcome = message.stopReason;
			const hasToolCalls = message.content.some((part) => part.type === "toolCall");
			const failed = ["aborted", "error", "length"].includes(message.stopReason);
			if (!hasToolCalls) {
				const thinking = message.content.filter((part) => part.type === "thinking");
				if (thinking.some((part) => part.thinking.trim())) {
					const thinkingMessage: AssistantMessage = {
						...message,
						content: thinking,
						stopReason: "stop",
						errorMessage: undefined,
					};
					component.updateContent(thinkingMessage, false);
					this.assistants.set(component, thinkingMessage);
				} else {
					this.removeAssistant(component);
				}
				const response = message.content.filter((part) => part.type !== "thinking");
				if (response.some((part) => part.type === "text" && part.text.trim()) || failed) {
					this.answer = this.createAssistant({ ...message, content: response }, component);
				}
			} else if (failed) {
				// A failed tool-call message may have no prose, but its interruption must stay visible.
				this.answer = this.createAssistant({ ...message, content: [] }, component);
			}
		}
		for (const [component, message] of this.assistants) {
			if (
				!message.content.some(
					(part) =>
						(part.type === "text" && part.text.trim()) || (part.type === "thinking" && part.thinking.trim()),
				) &&
				!["aborted", "error", "length"].includes(message.stopReason)
			) {
				this.removeAssistant(component);
			}
		}
		for (const tool of this.tools) tool.finish();
		this.expanded = false;
		this.rebuildLayout();
	}

	/** The existing global tool-expansion action also opens the group and all its tools. */
	setExpanded(expanded: boolean): void {
		for (const component of this.activity.children) {
			if ("setExpanded" in component && typeof component.setExpanded === "function") component.setExpanded(expanded);
		}
		if (!this.finished) return;
		this.expanded = expanded;
		this.rebuildLayout();
	}

	setOutputPad(padding: number): void {
		this.outputPad = padding;
	}

	/** Includes hidden components so settings and theme changes also reach collapsed content. */
	*getComponents(): Generator<Component> {
		for (const component of this.activity.children) {
			yield component instanceof ActivityToolComponent ? component.tool : component;
		}
		if (this.answer) yield this.answer;
	}

	private rebuildLayout(): void {
		this.layout.clear();
		if (this.activity.children.length > 0) {
			this.layout.addChild(new Spacer(1));
			this.layout.addChild(
				createDisclosureHeader(
					() => {
						const steps = this.tools.length + this.assistants.size;
						const status =
							this.outcome === "aborted"
								? "Interrupted"
								: this.outcome === "error"
									? "Failed"
									: this.outcome === "length"
										? "Truncated"
										: "Completed";
						const duration = this.durationMs === undefined ? "" : ` · ${Math.round(this.durationMs / 1000)}s`;
						const failures = this.tools.filter((entry) => entry.tool.hasError()).length;
						const errors = failures ? ` · ${failures} failed tool${failures === 1 ? "" : "s"}` : "";
						const color = status !== "Completed" || failures > 0 ? "warning" : "muted";
						return theme.fg(
							color,
							`${this.expanded ? "▾" : "▸"} ${status} ${steps} step${steps === 1 ? "" : "s"}${duration}${errors}`,
						);
					},
					() => this.outputPad,
					() => {
						this.onDisclosureToggle?.();
						this.expanded = !this.expanded;
						this.rebuildLayout();
					},
				),
			);
			if (this.expanded) this.layout.addChild(this.activity);
		}
		if (this.answer) this.layout.addChild(this.answer);
	}

	render(width: number): string[] {
		return this.layout.render(width).map((line) => truncateToWidth(line, width));
	}

	handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		return this.layout.handleMouse(event);
	}

	invalidate(): void {
		this.layout.invalidate();
		if (this.finished && !this.expanded) this.activity.invalidate();
	}
}

/** Visit transcript components even when activity groups are visually collapsed. */
export function* getTranscriptComponents(container: Container): Generator<Component> {
	for (const component of container.children) {
		yield component;
		if (component instanceof AgentActivityComponent) yield* component.getComponents();
	}
}
