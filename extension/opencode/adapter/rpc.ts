/**
 * The plugin RPC `agent-message-bus`, for a plugin that builds on the bus: what the connection can do, the bus tools as
 * calls, and events for the connection and for every entry put into the session. No answer carries the token, and none
 * carries a property that is `undefined`, which opencode refuses. A declared error always has a `data` object: without
 * one opencode hands the caller `rpc.internal` instead.
 */
import type { Context } from "@opencode/plugin/promise/plugin";
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import { type BusConfig, BusError, type BusSession, type ConnectionState, type Entry, errorMessage, EXTENSION_NAME } from "../../client/index.ts";

const TEXT = { type: "string" } as const;
const FLAG = { type: "boolean" } as const;
const DATA = { type: "object" } as const;
const TOOLS = { type: "array", items: TEXT } as const;
const TOOL_CALL = { type: "object", properties: { tool: TEXT, args: DATA }, required: ["tool"] } as const;

export const BUS_RPC = {
	id: EXTENSION_NAME,
	methods: {
		status: {
			input: DATA,
			output: { type: "object", properties: { active: FLAG, state: TEXT, agent: TEXT, space: TEXT, tools: TOOLS, settings: DATA }, required: ["active", "tools"] },
		},
		call: {
			input: TOOL_CALL,
			output: { type: "object", properties: { result: {} }, required: ["result"] },
			errors: { bus: { type: "object", properties: { code: TEXT } } },
		},
		run: {
			input: TOOL_CALL,
			output: { type: "object", properties: { isError: FLAG, text: TEXT }, required: ["isError", "text"] },
		},
	},
	events: {
		connection: { schema: { type: "object", properties: { state: TEXT, agent: TEXT, space: TEXT, tools: TOOLS }, required: ["state", "agent", "space", "tools"] } },
		entry: { schema: { type: "object", properties: { entry: DATA, deliverAs: TEXT }, required: ["entry", "deliverAs"] } },
	},
} as const;

interface ToolCall {
	tool: string;
	args?: Record<string, unknown>;
}

/** What the RPC answers from: the plugin's current state. */
export interface RpcSource {
	/** Undefined while the plugin is not configured. */
	config: BusConfig | undefined;
	/** Undefined until the agent's session is known. */
	session(): BusSession | undefined;
	/** The tools of the running connection; undefined while there is none. */
	tools(): string[] | undefined;
	/** Resolves once everything the bus handed over so far is in the session. */
	settled(): Promise<void>;
	/** How long a call may take, so a caller never hangs on a server that does not answer. `bus_wait` has a limit of its own. */
	callLimitMs: number;
}

export interface BusRpc {
	connection(state: ConnectionState, tools: string[]): Promise<void>;
	entry(entry: Entry, deliverAs: string): Promise<void>;
}

const INACTIVE = "the bus plugin is not active";

function status({ config, session, tools }: RpcSource): Record<string, unknown> {
	const offered = tools();
	const state = session()?.connection();
	return {
		active: offered !== undefined,
		tools: offered ?? [],
		...(state && { state }),
		...(config && { agent: config.name, space: config.space, settings: settingsOf(config) }),
	};
}

/** The settings a plugin that builds on the bus has to agree with. */
const settingsOf = ({ exposure, staleTopicMessages, replyHints }: BusConfig) => ({ exposure, staleTopicMessages, replyHints });

export async function registerRpc(ctx: Context, source: RpcSource): Promise<BusRpc> {
	const { session, config, callLimitMs } = source;
	const limited = (tool: string, signal: AbortSignal) => (tool === "bus_wait" ? signal : AbortSignal.any([signal, AbortSignal.timeout(callLimitMs)]));
	const { events } = await ctx.rpc.register(BUS_RPC, {
		status: async () => status(source),
		async call(input, { signal, error }: RpcCallContext<(typeof BUS_RPC)["methods"]["call"]>) {
			const { tool, args = {} } = input as ToolCall;
			const bus = session();
			if (!bus) return error("bus", INACTIVE, { code: "unavailable" });
			try {
				return { result: await bus.call(tool, args, limited(tool, signal)) };
			} catch (failure) {
				return failure instanceof BusError ? error("bus", failure.message, { code: failure.code }) : error("bus", errorMessage(failure), {});
			}
		},
		async run(input, { signal }) {
			const { tool, args = {} } = input as ToolCall;
			const result = (await session()?.run(tool, args, limited(tool, signal))) ?? { isError: true, text: `unavailable: ${INACTIVE}` };
			await source.settled();
			return result;
		},
	});
	return {
		connection: async (state, tools) => {
			if (config) await events.emit("connection", { state, agent: config.name, space: config.space, tools });
		},
		// JSON leaves out the fields the entry does not have.
		entry: (entry, deliverAs) => events.emit("entry", { entry: JSON.parse(JSON.stringify(entry)), deliverAs }),
	};
}
