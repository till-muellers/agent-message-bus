/** Shared test doubles: the recording `pi.zod`, the fake bus server, an in-memory credential store and the one fake `pi`. */
import { afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, MessageRenderer } from "@oh-my-pi/pi-coding-agent";
import { type BusExtensionOptions, createBusExtension } from "../extension/index.ts";
import type { FetchLike, RemoteTool } from "../extension/pi/lib/bus/client.ts";
import type { CredentialStore, StoredCredentials } from "../extension/lib/session/stored-credentials.ts";
import type { Entry } from "../extension/pi/lib/bus/entry.ts";
import type { Zod } from "../extension/lib/bus/schema.ts";
import type { JsonSchema } from "../extension/pi/lib/bus/json-schema.ts";

/**
 * Recording stand-in for `pi.zod` (no zod package in this repo): nodes keep enough state to rebuild JSON schema.
 * Mirrors omp's omptype-backed shim surface: no `z.strictObject` (regression), objects use `.strict()`.
 */
export interface FakeNode {
	type: string;
	description?: string;
	isOptional?: boolean;
	shape?: Record<string, FakeNode>;
	isStrict?: boolean;
	int(): FakeNode;
	optional(): FakeNode;
	describe(text: string): FakeNode;
	strict(): FakeNode;
}

function fakeNode(fields: Partial<FakeNode> & { type: string }): FakeNode {
	return {
		...fields,
		int: () => fakeNode({ ...fields, type: "integer" }),
		optional: () => fakeNode({ ...fields, isOptional: true }),
		describe: description => fakeNode({ ...fields, description }),
		strict: () => fakeNode({ ...fields, isStrict: true }),
	} as FakeNode;
}

export const fakeZ = {
	string: () => fakeNode({ type: "string" }),
	number: () => fakeNode({ type: "number" }),
	boolean: () => fakeNode({ type: "boolean" }),
	object: (shape: Record<string, FakeNode>) => fakeNode({ type: "object", shape }),
};
export const z = fakeZ as unknown as Zod;

/** What the fake `pi.pi` components record: the children of a container, the text of a text. */
export interface FakeComponent {
	kind: "container" | "text";
	children: FakeComponent[];
	text?: string;
}

class FakeContainer implements FakeComponent {
	kind = "container" as const;
	children: FakeComponent[] = [];
	addChild(child: FakeComponent): void {
		this.children.push(child);
	}
}

class FakeText implements FakeComponent {
	kind = "text" as const;
	children: FakeComponent[] = [];
	constructor(readonly text = "") {}
}

/** Stand-in for `pi.pi`'s TUI components; the renderers only build trees of them. */
export const fakeComponents = { Container: FakeContainer, Text: FakeText } as unknown as ExtensionAPI["pi"];

export function toJson(node: FakeNode): JsonSchema {
	const out: JsonSchema = { type: node.type };
	if (node.description) out.description = node.description;
	if (node.shape) {
		out.properties = Object.fromEntries(Object.entries(node.shape).map(([k, v]) => [k, toJson(v)]));
		out.required = Object.entries(node.shape)
			.filter(([, v]) => v.isOptional !== true)
			.map(([k]) => k);
		if (node.isStrict) out.additionalProperties = false;
	}
	return out;
}

export const URL_ = "http://bus.test";
export const CODE = "k7m2-x9pq";

export function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

/** An inbox stream that stays open: `opened` resolves once the extension reads it; `push` sends an entry, `close` ends it. */
export function liveStream() {
	const encoder = new TextEncoder();
	const opened = Promise.withResolvers<void>();
	let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
	// No queue to fill ahead: `pull` runs only when the extension reads.
	const body = new ReadableStream<Uint8Array>(
		{
			start: c => void (controller = c),
			pull: () => opened.resolve(),
		},
		{ highWaterMark: 0 },
	);
	return {
		response: () => new Response(body),
		opened: opened.promise,
		push: (e: Entry) => controller?.enqueue(encoder.encode(frame(e))),
		close: () => controller?.close(),
	};
}

export function entry(id: number, extra: Partial<Entry> = {}): Entry {
	return { id, space: "demo", type: "direct_message", from: "lead", critical: false, class: "queue", body: `body ${id}`, createdAt: "2026-11-08T10:00:00.5Z", ...extra };
}

export function frame(e: Entry): string {
	return `id: ${e.id}\nevent: inbox\ndata: ${JSON.stringify(e)}\n\n`;
}

export function errorResponse(status: number, code: string, message: string): Response {
	return Response.json({ error: { code, message } }, { status });
}

export interface Call {
	url: string;
	method: string;
	auth: string | undefined;
	body: unknown;
}

export type ToolHandler = (args: Record<string, unknown>, auth: string | undefined) => Response | Promise<Response>;

export interface FakeBusOptions {
	/** Each inbox stream open shifts the next response; none left answers 401 `invalid token`. */
	streams?: (() => Response)[];
	/** `POST /v1/tools/<name>` handlers; unknown tools answer `{result: {acked: 1}}`. */
	tools?: Record<string, ToolHandler>;
	/** `GET /v1/guide`; "GUIDE" by default. */
	guide?: () => Response;
	/** What `GET /v1/tools` lists. */
	list?: RemoteTool[];
	/** The protocol `GET /healthz` reports; "none" answers without the header. */
	protocol?: number | "none";
}

/** The fake server's `POST /v1/invites/accept`: `CODE` (any case and dashes) admits member worker of demo with `acc-tok`. */
function acceptInviteResponse(auth: string | undefined): Response {
	const code = (auth ?? "").replace("Bearer ", "").toLowerCase().replace(/[^a-z0-9]/g, "");
	if (code !== CODE.replace("-", "")) return errorResponse(401, "unauthenticated", "invalid or expired invite code");
	return Response.json({ name: "worker", space: "demo", token: "acc-tok" });
}

/** Fake bus server following the HTTP contract; records every call. */
export function fakeBus({ streams = [], tools = {}, list = [], protocol = 2, guide = () => new Response("GUIDE") }: FakeBusOptions = {}) {
	const calls: Call[] = [];
	const fetchFn: FetchLike = async (url, init) => {
		const body = init.body ? JSON.parse(init.body) : undefined;
		calls.push({ url, method: init.method, auth: init.headers.Authorization, body });
		if (url.endsWith("/healthz")) {
			const headers = protocol === "none" ? {} : { "Agent-Bus-Protocol": String(protocol) };
			return new Response("ok", { status: 200, headers });
		}
		if (url.endsWith("/v1/inbox/stream")) return streams.shift()?.() ?? errorResponse(401, "unauthenticated", "invalid token");
		if (url.endsWith("/v1/tools")) return Response.json(list);
		if (url.endsWith("/v1/guide")) return guide();
		if (url.endsWith("/v1/invites/accept")) return acceptInviteResponse(init.headers.Authorization);
		const handler = tools[url.slice(url.lastIndexOf("/") + 1)];
		return handler ? handler(body ?? {}, init.headers.Authorization) : Response.json({ result: { acked: 1 } });
	};
	return { calls, fetchFn };
}

export const listSpaces: RemoteTool = { name: "bus_list_spaces", description: "List", inputSchema: { type: "object", properties: {} } };

/** A bus whose token is member w and whose only tool, bus_list_spaces, echoes the caller's bearer. */
export function memberBus(options: FakeBusOptions = {}) {
	return fakeBus({
		tools: {
			bus_whoami: () => Response.json({ result: { kind: "member", name: "w", spaces: [] } }),
			bus_list_spaces: (_args, auth) => Response.json({ result: auth }),
		},
		list: [listSpaces],
		...options,
	});
}

export const callsTo = (bus: { calls: Call[] }, suffix: string) => bus.calls.filter(c => c.url.endsWith(suffix));

export const noSleep = async (): Promise<void> => {};

/** Resolves once `condition` holds, polling every millisecond; fails after a second (an outcome of background work, no fixed wait). */
export async function until(condition: () => boolean): Promise<void> {
	const deadline = Date.now() + 1000;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("condition not met in time");
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 1);
		await promise;
	}
}

export function memoryStore(initial?: StoredCredentials): CredentialStore & { value: StoredCredentials | undefined } {
	const store = {
		value: initial,
		path: "mem",
		load: async () => store.value,
		save: async (c: StoredCredentials) => void (store.value = c),
		clear: async () => {
			const had = store.value !== undefined;
			store.value = undefined;
			return had;
		},
	};
	return store;
}

/** A temp-dir factory for the calling `describe`; the dirs are removed after each test. */
export function useTempDirs(): () => Promise<string> {
	const dirs: string[] = [];
	afterEach(async () => {
		for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
	});
	return async () => {
		const dir = await mkdtemp(join(tmpdir(), "amb-"));
		dirs.push(dir);
		return dir;
	};
}

export interface BootTool {
	name: string;
	description: string;
	parameters: unknown;
	defaultInactive?: boolean;
	loadMode?: string;
	approval?: string;
	execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }>;
	renderCall?: (args: unknown, options: { expanded: boolean; isPartial: boolean }, theme: { fg(color: string, text: string): string; bold(text: string): string }) => unknown;
}

/** Per-session inputs of the fake omp; mutate them to model a session switch. */
export interface BootSession {
	kind?: string;
	/** The agent id omp gives the session (`ctx.agent.id`). */
	agentId?: string;
	mode?: string;
	cwd?: string;
	flags?: Record<string, string>;
	sessionFile?: string;
	/** Whether the agent is idle; idle by default. */
	idle?: boolean;
	/** `setActiveTools` takes a macrotask, as in omp where it refreshes the tool registry; a stream that is already open can deliver first. */
	slowActivation?: boolean;
}

export interface Sent {
	message: { customType: string; content: string; display: boolean; details?: unknown };
	options: unknown;
	/** The active tool set at the moment omp received the message: a turn it starts lists exactly these. */
	activeTools: string[];
}

interface Ctx {
	mode: string;
	cwd: string;
	agent: { kind: string; id?: string };
	ui: { notify(message: string): void; setStatus(key: string, text: string | undefined): void };
	sessionManager: { getSessionFile(): string | undefined };
	isIdle(): boolean;
}

type Handler = (event: unknown, ctx: Ctx) => unknown;

function sessionContext(session: BootSession, notes: string[], statuses: Map<string, string>): Ctx {
	return {
		get mode() {
			return session.mode ?? "print";
		},
		get cwd() {
			return session.cwd ?? "/w";
		},
		get agent() {
			return { kind: session.kind ?? "main", id: session.agentId };
		},
		ui: {
			notify: message => void notes.push(message),
			setStatus: (key, text) => void (text === undefined ? statuses.delete(key) : statuses.set(key, text)),
		},
		sessionManager: { getSessionFile: () => session.sessionFile },
		isIdle: () => session.idle ?? true,
	};
}

/** omp's extension event bus (`utils/event-bus.ts`) without its safety net: a throwing listener reaches the emitter. */
export interface FakeEvents {
	emit(channel: string, data: unknown): void;
	on(channel: string, handler: (data: unknown) => void): () => void;
}

export function fakeEvents(): FakeEvents {
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	return {
		emit: (channel, data) => {
			for (const handler of listeners.get(channel) ?? []) handler(data);
		},
		on(channel, handler) {
			const set = listeners.get(channel) ?? new Set();
			listeners.set(channel, set.add(handler));
			return () => void set.delete(handler);
		},
	};
}

/** Records what a logger receives; `warning(m)` resolves once `agent-bus: m` was logged. */
function recordingLogger() {
	const warnings: string[] = [];
	const waiters: { message: string; resolve(): void }[] = [];
	const warn = (message: string) => {
		warnings.push(message);
		for (const waiter of waiters) if (waiter.message === message) waiter.resolve();
	};
	const warning = (text: string): Promise<void> => {
		const message = `agent-bus: ${text}`;
		if (warnings.includes(message)) return Promise.resolve();
		const { promise, resolve } = Promise.withResolvers<void>();
		waiters.push({ message, resolve });
		return promise;
	};
	return { warnings, warning, logger: { warn, info: () => {}, error: () => {}, debug: () => {} } };
}

type Command = { description: string; handler: (args: string, ctx: Ctx) => Promise<void> };

/** One booted extension instance and what the fake omp recorded for it. */
export interface Booted {
	tools: BootTool[];
	tool(name: string): BootTool;
	notes: string[];
	warnings: string[];
	/** Resolves once `agent-bus: <text>` was logged. */
	warning(text: string): Promise<void>;
	userMessages: string[];
	sent: Sent[];
	emit(event: string, payload?: unknown): Promise<void>;
	run(args: string): Promise<void>;
	/** Fires the `context` event with the messages of a model request; resolves to what the last handler returned. */
	context(messages: readonly unknown[]): Promise<unknown>;
	commands: Command[];
	active(): string[];
	/** The message renderers by custom type. */
	renderers: Map<string, MessageRenderer>;
	/** The footer status entries by key (`ctx.ui.setStatus`). */
	statuses: Map<string, string>;
}

/**
 * The one fake omp: loads the extension against a recording `pi` whose active tool set starts as `read` plus a foreign
 * `bus_` tool. Tools registered with `defaultInactive` stay out of the active set until the extension activates them.
 */
export function boot(options: BusExtensionOptions, session: BootSession = {}, events: FakeEvents = fakeEvents()): Promise<Booted> {
	return bootExtension(createBusExtension({ sleep: noSleep, ...options }), session, events);
}

/** Loads one extension instance of `extension`: a main session and its subagents share one factory, as in omp. */
export async function bootExtension(extension: (pi: ExtensionAPI) => Promise<void>, session: BootSession = {}, events: FakeEvents = fakeEvents()): Promise<Booted> {
	const tools: BootTool[] = [];
	let active = ["read", "bus_foreign"];
	let loaded = false;
	const handlers: Record<string, Handler[]> = {};
	const commands: Command[] = [];
	const notes: string[] = [];
	const userMessages: string[] = [];
	const sent: Sent[] = [];
	const { warnings, warning, logger } = recordingLogger();
	const renderers = new Map<string, MessageRenderer>();
	const pi = {
		zod: z,
		pi: fakeComponents,
		registerMessageRenderer: (customType: string, renderer: MessageRenderer) => void renderers.set(customType, renderer),
		registerTool: (tool: BootTool) => {
			tools.push(tool);
			// omp activates tools registered at load; one registered later in a main session waits for `setActiveTools`.
			if (!tool.defaultInactive && (!loaded || session.kind === "sub")) active.push(tool.name);
		},
		registerFlag: () => {},
		getFlag: (name: string) => session.flags?.[name],
		sendUserMessage: (text: string) => void userMessages.push(text),
		sendMessage: (message: Sent["message"], options: unknown) => void sent.push({ message, options, activeTools: [...active] }),
		getActiveTools: () => [...active],
		setActiveTools: async (names: string[]) => {
			if (session.slowActivation) await Bun.sleep(0);
			active = names;
		},
		registerCommand: (_name: string, command: Command) => void commands.push(command),
		on: (event: string, handler: Handler) => void (handlers[event] ??= []).push(handler),
		events,
		logger,
	} as unknown as ExtensionAPI;
	await extension(pi);
	loaded = true;
	const statuses = new Map<string, string>();
	const ctx = sessionContext(session, notes, statuses);
	const emit = async (event: string, payload: unknown = { type: event }) => {
		for (const handler of handlers[event] ?? []) await handler(payload, ctx);
	};
	const tool = (name: string): BootTool => {
		const found = tools.find(t => t.name === name);
		if (!found) throw new Error(`tool ${name} not registered`);
		return found;
	};
	const run = (args: string) => commands[0].handler(args, ctx);
	const context = async (messages: readonly unknown[]) => {
		let result: unknown;
		for (const handler of handlers["context"] ?? []) result = await handler({ type: "context", messages }, ctx);
		return result;
	};
	return { tools, tool, notes, warnings, warning, userMessages, sent, emit, run, context, commands, active: () => active, renderers, statuses };
}
