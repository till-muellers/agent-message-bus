/**
 * The bus session's host in opencode: entries become synthetic messages of the agent's own session, the tools are
 * registered with opencode, and connection and entries are published to other plugins. opencode's calls are
 * asynchronous, so they run in order: an entry never starts a run whose tool list lacks the bus tools, and another
 * plugin hears of an entry once this process has put it into the session.
 */
import type { Context } from "@opencode/plugin/promise/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { type BusHost, type BusTool, errorMessage, EXTENSION_NAME, turnLines } from "../../client/index.ts";
import type { Deliveries } from "./deliveries.ts";
import type { InOrder } from "./in-order.ts";
import type { Report } from "./report.ts";
import type { BusRpc } from "./rpc.ts";

export interface HostDeps {
	ctx: Context;
	/** Whether the agent's own session is in a run. */
	busy(): boolean;
	deliveries: Deliveries;
	rpc: BusRpc;
	inOrder: InOrder;
	report: Report;
}

export interface OpencodeHost extends BusHost {
	/** The names of the offered tools; undefined before they are offered and after they were withdrawn. */
	tools(): string[] | undefined;
}

export function createOpencodeHost({ ctx, busy, deliveries, rpc, inOrder, report }: HostDeps): OpencodeHost {
	let offered: string[] | undefined;
	let registration: { dispose(): Promise<void> } | undefined;
	const run = (what: string, work: () => Promise<unknown>) => inOrder.add(work, error => report(`${what}: ${errorMessage(error)}`, false));

	return {
		tools: () => offered,
		phase: () => (busy() ? "interactive-busy" : "interactive-idle"),
		// A synthetic message starts a run in an idle session and reaches a busy one before its next model call.
		handOver(message, cls) {
			const resume = cls !== "deferred";
			const deliverAs = resume ? "steer" : "nextTurn";
			deliveries.add(message, resume, deliverAs);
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
		// `deliveries` publishes the entry, once opencode has taken it.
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
