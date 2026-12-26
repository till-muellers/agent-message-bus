/**
 * An opencode process with this one plugin: sessions with a durable inbox and runs, hooks, events, plugin RPC and
 * tools. It follows opencode 2.6.7 where the plugin can notice the difference; `ctx` offers nothing else.
 */
import type { Context, Plugin } from "@opencode/plugin/promise/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { Compile } from "typebox/compile";

type Json = Record<string, unknown>;
type Hook = (event: never) => unknown;

/** What one model call receives, after the hooks. */
export interface ModelRequest {
	sessionID: string;
	system: string[];
	texts: string[];
	tools: string[];
}

/** The model's answer; `calls` run and lead to the next model call. */
export type ModelReply = { calls?: { tool: string; input: Json }[] } | void;

export interface FakeOptions {
	/** Sets up a new plugin per process, so nothing but `globalThis` outlives a reload. */
	plugin(): Plugin;
	options?: Json;
	/** Answers a model call; hold the promise to keep the session busy, throw to fail the run. */
	model?(request: ModelRequest): ModelReply | Promise<ModelReply>;
}

export interface SyntheticInput {
	sessionID: string;
	id: string;
	text: string;
	description?: string;
	metadata?: Json;
	resume?: boolean;
	time?: { created: number };
}

interface Session {
	parentID?: string;
	history: SyntheticInput[];
	inbox: SyntheticInput[];
	run?: Promise<void>;
}

interface RpcDefinition {
	id: string;
	methods: Record<string, { input: object; output: object; errors?: Record<string, object> }>;
	events: Record<string, { schema: object }>;
}
type RpcHandler = (input: unknown, context: { signal: AbortSignal; error(type: string, message: string, data: unknown): Error }) => Promise<unknown>;

export type FakeOpencode = Awaited<ReturnType<typeof startOpencode>>;

/** The sessions of every fake: a root session, its subagent's, and another root session. */
export const SESSIONS: Record<string, { parentID?: string }> = { ses_root: {}, ses_child: { parentID: "ses_root" }, ses_other: {} };

export async function startOpencode({ plugin, options = {}, model }: FakeOptions) {
	const sessions = new Map<string, Session>(Object.entries(SESSIONS).map(([id, info]) => [id, { ...info, history: [], inbox: [] }]));
	const requests: ModelRequest[] = [];
	const published: { type: string; data: Json }[] = [];
	const admitted: SyntheticInput[] = [];
	const usedIds = new Map<string, string>();
	let refusals = 0;
	let ids = 0;
	emptyProcess();
	let host = createHost();
	await host.load();

	/** What ends with the process. */
	function createHost() {
		let hooks: { name: string; callback: Hook }[] = [];
		let transforms = new Set<(editor: { add(tool: Info): void }) => void>();
		let listeners = new Set<(type: string, data: Json) => void>();
		let rpc: { definition: RpcDefinition; handlers: Record<string, RpcHandler> } | undefined;
		let cleanup: unknown;

		const ctx = {
			location: { directory: "C:\\home" },
			options,
			event: { subscribe: ({ types }: { types: string[] }) => subscribe(types) },
			rpc: { register },
			session: {
				get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, parentID: find(sessionID).parentID }),
				hook: async (name: string, callback: Hook) => void hooks.push({ name, callback }),
				synthetic: async (input: SyntheticInput) => synthetic(input),
			},
			tool: {
				async transform(callback: (editor: { add(tool: Info): void }) => void) {
					transforms.add(callback);
					return { dispose: async () => void transforms.delete(callback) };
				},
			},
		};

		async function* subscribe(types: string[]): AsyncGenerator<{ type: string; data: Json }> {
			const waiting: { type: string; data: Json }[] = [];
			let wake = () => {};
			listeners.add((type, data) => {
				if (types.includes(type)) waiting.push({ type, data });
				wake();
			});
			for (;;) {
				while (waiting.length > 0) yield waiting.shift()!;
				await new Promise<void>(resolve => (wake = resolve));
			}
		}

		async function register(definition: RpcDefinition, handlers: Record<string, RpcHandler>) {
			rpc = { definition, handlers };
			const emit = async (name: string, data: Json) => publish(`rpc.${definition.id}.${name}`, checked(definition.events[name]!.schema, data));
			return { events: { emit } };
		}

		return {
			async load(): Promise<void> {
				cleanup = await plugin().setup(ctx as unknown as Context);
			},
			/** The plugin's scope closes: its hooks, tools, RPC and subscriptions are gone. */
			async unload(): Promise<void> {
				if (typeof cleanup === "function") await cleanup();
				hooks = [];
				transforms = new Set();
				listeners = new Set();
				rpc = undefined;
			},
			async trigger<E extends object>(name: string, event: E): Promise<E> {
				for (const hook of hooks) if (hook.name === name) await hook.callback(event as never);
				return event;
			},
			tools(): Map<string, Info> {
				const tools = new Map<string, Info>();
				for (const transform of transforms) transform({ add: tool => void tools.set(tool.name, tool) });
				return tools;
			},
			notify: (type: string, data: Json) => {
				for (const listener of listeners) listener(type, data);
			},
			/** Failures reach the caller as plain objects, and an undeclared one without its cause. */
			async call(method: string, input: Json, signal = new AbortController().signal): Promise<unknown> {
				const { definition, handlers } = rpc!;
				const { input: schema, output, errors } = definition.methods[method]!;
				const error = (type: string, message: string, data: unknown) => Object.assign(new Error(message), { declared: { type, message, data: checked(errors![type]!, data) } });
				const result = await handlers[method]!(checked(schema, input), { signal, error });
				if (result instanceof Error) throw (result as Error & { declared: unknown }).declared;
				return checked(output, result);
			},
		};
	}

	function publish(type: string, data: Json): void {
		published.push({ type, data });
		host.notify(type, data);
	}

	function find(sessionID: string): Session {
		const session = sessions.get(sessionID);
		if (!session) throw new Error(`Session not found: ${sessionID}`);
		return session;
	}

	/** The first message with an id wins: a repetition returns it and wakes nobody. */
	function synthetic(input: SyntheticInput): SyntheticInput {
		if (refusals > 0) {
			refusals--;
			throw new Error("opencode refused it");
		}
		const message = { ...structuredClone(input), id: input.id ?? nextId() };
		if (!message.id.startsWith("msg_")) throw new Error(`not a message id: ${message.id}`);
		const owner = usedIds.get(message.id);
		if (owner !== undefined && owner !== message.sessionID) throw new Error(`${message.id} belongs to another session`);
		if (owner !== undefined) return { ...message, time: { created: 0 } };
		message.time = { created: Date.now() };
		admitted.push(message);
		admit(message);
		if (message.resume !== false) resume(message.sessionID);
		return message;
	}

	const nextId = (): string => `msg_${++ids}`;

	function admit(message: SyntheticInput): void {
		usedIds.set(message.id, message.sessionID);
		find(message.sessionID).inbox.push(message);
	}

	/** Starts a run for what waits in the inbox, unless one is going. */
	function resume(sessionID: string): void {
		const session = find(sessionID);
		if (session.run || session.inbox.length === 0) return;
		session.run = run(sessionID, session, host);
	}

	async function run(sessionID: string, session: Session, current: typeof host): Promise<void> {
		await Promise.resolve();
		publish("session.execution.started", { sessionID });
		let end = "succeeded";
		try {
			for (let calls = false; session.inbox.length > 0 || calls; ) calls = await step(sessionID, session, current);
		} catch {
			end = "failed";
		}
		// After a restart a leftover run touches nothing.
		if (current !== host) return;
		session.run = undefined;
		publish(`session.execution.${end}`, { sessionID });
	}

	/** One model call; true when it asked for tools and has to be called again. */
	async function step(sessionID: string, session: Session, current: typeof host): Promise<boolean> {
		session.history.push(...session.inbox.splice(0));
		const { system, messages } = await current.trigger("context", { sessionID, system: [{ type: "text", text: "base prompt" }], messages: request(session) });
		const seen = { sessionID, system: system.map(part => part.text), texts: messages.map(message => message.text), tools: [...current.tools().keys()] };
		requests.push(seen);
		const calls = (await model?.(seen))?.calls ?? [];
		for (const { tool, input } of calls) session.history.push({ sessionID, id: nextId(), text: await callTool(tool, input).catch(error => `Error: ${error.message}`) });
		return calls.length > 0;
	}

	const request = (session: Session) => session.history.map(({ text, metadata }) => ({ text, metadata: structuredClone(metadata) }));

	async function callTool(name: string, input: Json, signal = new AbortController().signal): Promise<string> {
		const result = await host.tools().get(name)!.execute(input, { signal } as Parameters<Info["execute"]>[1]);
		return result.content as string;
	}

	return {
		/** Every model call so far. */
		requests,
		/** Every event so far, the plugin's RPC events included. */
		published,
		/** Every synthetic message opencode took. */
		admitted,
		async prompt(sessionID: string, text: string): Promise<void> {
			await host.trigger("prompt", { sessionID, prompt: { text } });
			admit({ sessionID, id: nextId(), text });
			resume(sessionID);
		},
		/** Resolves when the session has no run. */
		async idle(sessionID = "ses_root"): Promise<void> {
			for (let session = find(sessionID); session.run; ) await session.run;
		},
		/** opencode summarizes the session: the history is sent once more, then only the summary is left of it. */
		async compact(sessionID = "ses_root"): Promise<void> {
			const session = find(sessionID);
			session.history.push(...session.inbox.splice(0));
			await host.trigger("compaction", { sessionID, system: [], messages: request(session) });
			session.history = [{ sessionID, id: nextId(), text: "summary" }];
		},
		/** The user cancels the run: what waits in the inbox stays there until the next prompt of the session. */
		cancel(sessionID = "ses_root"): void {
			find(sessionID).run = undefined;
			publish("session.execution.interrupted", { sessionID });
		},
		/** opencode refuses the next synthetic message. */
		refuseNext: () => void refusals++,
		callTool,
		tools: () => host.tools(),
		rpc: (method: string, input: Json, signal?: AbortSignal) => host.call(method, input, signal),
		/** opencode sets the plugin up again in the same process, as after a change of a watched config file. */
		async reload(): Promise<void> {
			await host.unload();
			await host.load();
		},
		/** The process is killed and a new one starts: `globalThis` is empty, the sessions and their inboxes are not. */
		async restart(): Promise<void> {
			host = createHost();
			for (const session of sessions.values()) session.run = undefined;
			emptyProcess();
			await host.load();
		},
	};
}

/** Forgets what the plugin keeps on `globalThis`. */
function emptyProcess(): void {
	for (const key of Object.getOwnPropertySymbols(globalThis)) if (key.description?.startsWith("till-muellers.")) delete (globalThis as Record<symbol, unknown>)[key];
}

/** Checked against its schema as opencode does, which also refuses a property that is there but `undefined`. */
function checked(schema: object, value: unknown): Json {
	if (hasUndefined(value) || !Compile(schema as never).Check(value)) throw { type: "rpc.invalid", message: `does not fit the schema: ${JSON.stringify(value)}` };
	return structuredClone(value) as Json;
}

function hasUndefined(value: unknown): boolean {
	return value === undefined || (typeof value === "object" && value !== null && Object.values(value).some(hasUndefined));
}
