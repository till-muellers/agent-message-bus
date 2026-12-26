/**
 * The bus session's host in opencode: entries become synthetic messages of the agent's own session, the tools are
 * registered with opencode, and connection and entries are published to other plugins. opencode's calls are
 * asynchronous, so they run in order: an entry never starts a run whose tool list lacks the bus tools, and another
 * plugin hears of an entry once this process has put it into the session.
 */
import type { Context } from "@opencode/plugin/promise/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { type BusConfig, type BusHost, type BusTool, errorMessage, EXTENSION_NAME, turnLines } from "../../client/index.ts";
import type { InOrder } from "./in-order.ts";
import { type EntryMessage, entryMessages } from "./messages.ts";
import type { BusRpc } from "./rpc.ts";

export interface HostDeps {
	ctx: Context;
	config: BusConfig;
	/** The agent's own session, which is known before the bus session starts. */
	session(): string;
	/** Whether the own session is in a run. */
	busy(): boolean;
	rpc: BusRpc;
	inOrder: InOrder;
	/** The bus sent an entry again that opencode already has. */
	replayed(entryId: number): void;
	report(message: string): void;
}

export interface OpencodeHost extends BusHost {
	/** The names of the offered tools; undefined before they are offered and after they were withdrawn. */
	tools(): string[] | undefined;
}

export function createOpencodeHost({ ctx, config, session, busy, rpc, inOrder, replayed, report }: HostDeps): OpencodeHost {
	let offered: string[] | undefined;
	let registration: { dispose(): Promise<void> } | undefined;
	const run = (what: string, work: () => Promise<unknown>) => inOrder.add(work, error => report(`${what}: ${errorMessage(error)}`));

	async function put(sessionID: string, message: EntryMessage, resume: boolean, deliverAs: string): Promise<void> {
		const { entry, ...synthetic } = message;
		const asked = Date.now();
		const { time } = await ctx.session.synthetic({ sessionID, ...synthetic, resume });
		// For an entry it already has, opencode returns the earlier message and starts nothing.
		if (time.created < asked) replayed(entry.id);
		else await rpc.entry(entry, deliverAs);
	}

	return {
		tools: () => offered,
		phase: () => (busy() ? "interactive-busy" : "interactive-idle"),
		// A synthetic message starts a run in an idle session and reaches a busy one before its next model call.
		handOver(message, cls) {
			const sessionID = session();
			const resume = cls !== "deferred";
			const deliverAs = resume ? "steer" : "nextTurn";
			for (const each of entryMessages(config, sessionID, message)) run(`entry ${each.entry.id}`, () => put(sessionID, each, resume, deliverAs));
			return deliverAs;
		},
		offerTools(tools, exposure) {
			offered = tools.map(tool => tool.name);
			if (exposure === "deferred") return;
			const infos = tools.map(tool => opencodeTool(tool, inOrder));
			run("the bus tools", async () => {
				registration = await ctx.tool.transform(editor => {
					for (const info of infos) editor.add(info);
				});
			});
		},
		withdrawTools() {
			offered = undefined;
			run("the bus tools", async () => registration?.dispose());
		},
		// `put` publishes the entry, once opencode has taken it.
		entry: () => {},
		connection: state => run("the connection event", () => rpc.connection(state, offered ?? [])),
		contextLines: turnLines,
		report,
	};
}

/** The tool as opencode registers it: one permission action for all, and a thrown error is what the model reads. */
function opencodeTool({ name, description, inputSchema, execute }: BusTool, inOrder: InOrder): Info {
	return {
		name,
		description,
		input: { ...inputSchema },
		options: { codemode: false, permission: EXTENSION_NAME },
		async execute(input, { signal }) {
			const content = await execute(input as Record<string, unknown>, signal);
			// An entry that ended a `bus_wait` early follows right after its result.
			await inOrder.settled();
			return { content };
		},
	};
}
