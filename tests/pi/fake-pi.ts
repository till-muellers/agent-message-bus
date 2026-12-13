/** The one fake pi of the pi package's tests: the parts of `ExtensionAPI` and `ExtensionContext` the adapter uses, recorded. */
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createBusExtension, type BusExtensionOptions } from "../../extension/pi/index.ts";
import type { ProcessState } from "../../extension/pi/adapter/process-state.ts";
import { type FakeEvents, fakeEvents, noSleep } from "../fakes.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

export interface Notice {
	message: string;
	level: string | undefined;
}

export interface FakePiOptions {
	/** What `pi.getSettings()` returns (pi's merged settings). */
	settings?: Record<string, unknown>;
	mode?: "tui" | "rpc" | "print" | "json";
	idle?: boolean;
	trusted?: boolean;
	events?: FakeEvents;
	/** A run started with `--no-tools`: pi configures no tool, so `pi.getAllTools()` is empty. */
	noTools?: boolean;
}

/** pi's built-in tools, configured in every run but a `--no-tools` one. */
const BUILTIN_TOOLS = ["read", "bash", "edit", "write"];

/** A sent custom message with the options it was sent with. */
export interface Sent {
	message: { customType: string; content: string; display: boolean; details: { entryIds: number[] } };
	options: { deliverAs?: string; triggerTurn?: boolean } | undefined;
}

export function fakePi(options: FakePiOptions = {}) {
	const handlers = new Map<string, Handler[]>();
	const tools = new Map<string, ToolDefinition>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> | void }>();
	const sent: Sent[] = [];
	const notices: Notice[] = [];
	const active = new Set<string>();
	const state = { settings: options.settings ?? {}, idle: options.idle ?? true, reloads: 0, loading: true, stale: false };
	/** What the extension touched after pi dropped its runtime; pi throws there, as this fake does. */
	const staleUses: string[] = [];
	const live = <A extends unknown[], R>(name: string, method: (...args: A) => R) => (...args: A): R => {
		if (state.stale) {
			staleUses.push(name);
			throw new Error(`stale ${name}: this extension ctx is stale after session replacement or reload`);
		}
		return method(...args);
	};
	const events = options.events ?? fakeEvents();
	const ctx = {
		mode: options.mode ?? "rpc",
		hasUI: options.mode !== "print" && options.mode !== "json",
		cwd: ".",
		ui: { notify: live("ctx.ui.notify", (message: string, level?: string) => void notices.push({ message, level })) },
		isIdle: live("ctx.isIdle", () => state.idle),
		isProjectTrusted: () => options.trusted ?? true,
		reload: async () => void state.reloads++,
	};
	const pi = {
		events,
		on: (event: string, handler: Handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerTool: live("pi.registerTool", (tool: ToolDefinition) => {
			tools.set(tool.name, tool);
			if ((tool.exposure ?? "direct") === "direct") active.add(tool.name);
		}),
		registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> | void }) => void commands.set(name, command),
		sendMessage: live("pi.sendMessage", (message: Sent["message"], sendOptions?: Sent["options"]) => void sent.push({ message, options: sendOptions })),
		getSettings: () => {
			if (state.loading) throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
			return structuredClone(state.settings);
		},
		getActiveTools: live("pi.getActiveTools", () => [...active]),
		getAllTools: live("pi.getAllTools", () => (options.noTools ? [] : [...BUILTIN_TOOLS, ...tools.keys()].map(name => ({ name })))),
		setActiveTools: live("pi.setActiveTools", (names: string[]) => {
			active.clear();
			for (const name of names) if (tools.has(name)) active.add(name);
		}),
	};
	async function emit(event: string, payload: unknown = {}): Promise<unknown[]> {
		const results: unknown[] = [];
		for (const handler of handlers.get(event) ?? []) results.push(await handler(payload, ctx));
		// pi drops the runtime once its session_shutdown handlers ran.
		if (event === "session_shutdown") state.stale = true;
		return results;
	}
	return { pi: pi as unknown as ExtensionAPI, ctx, state, tools, active, commands, sent, notices, staleUses, events, emit };
}

export type FakePi = ReturnType<typeof fakePi>;

/** A fresh process: no fallback variables, no stream opened yet. */
export const freshState = (env: ProcessState["env"] = {}): ProcessState => ({ env });

/** Loads the adapter into a fake pi, as pi's loader does: the factory first, then the runtime binds. */
export function load(fake: FakePi, options: BusExtensionOptions = {}): FakePi {
	createBusExtension({ sleep: noSleep, state: freshState(), env: {}, ...options })(fake.pi);
	fake.state.loading = false;
	return fake;
}

/** Resolves once `check` holds, polling the event loop; fails after `ms`. */
export async function until(check: () => boolean, ms = 2000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("condition not reached");
		await Bun.sleep(1);
	}
}
