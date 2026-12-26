/** The bus session of one setup of the plugin, begun with the first prompt of the agent's own session. */
import type { Context } from "@opencode/plugin/promise/plugin";
import { type BusConfig, type BusSession, type BusSessionDeps, createBusSession, createClient, errorMessage } from "../../client/index.ts";
import { createDeliveries, type Deliveries } from "./deliveries.ts";
import { createOpencodeHost, type OpencodeHost } from "./host.ts";
import { createInOrder } from "./in-order.ts";
import type { FolderState } from "./process-state.ts";
import type { Report } from "./report.ts";
import { registerRpc } from "./rpc.ts";
import { followRuns } from "./runs.ts";

export interface ConnectionDeps extends Pick<BusSessionDeps, "fetchFn" | "sleep" | "now"> {
	ctx: Context;
	/** Undefined while the plugin is not configured: it answers the RPC and never connects. */
	config: BusConfig | undefined;
	folder: FolderState;
	callLimitMs: number;
	report: Report;
}

export interface BusConnection {
	/** Connects as the agent of the own session, which is known by then; once. */
	start(): void;
	/** The own session is about to get a prompt. */
	prompted: Deliveries["prompted"];
	carried: Deliveries["carried"];
	/** The agent-bus-context block for a model request. */
	block(): string | undefined;
	stop(): void;
}

/** Resolves once the plugin RPC answers. */
export async function createConnection({ ctx, config, folder, callLimitMs, report, ...io }: ConnectionDeps): Promise<BusConnection | undefined> {
	const unloaded = new AbortController();
	const inOrder = createInOrder(unloaded.signal);
	let host: OpencodeHost | undefined;
	let session: BusSession | undefined;
	const rpc = await registerRpc(ctx, { config, session: () => session, tools: () => host?.tools(), settled: inOrder.settled, callLimitMs });
	if (!config) return undefined;

	const own = () => folder.session!;
	const log = (message: string) => report(message, true);
	const runs = followRuns(ctx, error => log(`no longer sees when a run starts or ends: ${errorMessage(error)}`));
	const deliveries = createDeliveries({ ctx, config, session: own, rpc, inOrder, consume: ids => session?.consume(ids), refused: log });

	return {
		start() {
			if (session) return;
			host = createOpencodeHost({ ctx, busy: () => runs.has(own()), deliveries, rpc, inOrder, report });
			session = createBusSession({ ...io, config, client: createClient(io.fetchFn), state: folder, host });
		},
		prompted: deliveries.prompted,
		carried: deliveries.carried,
		block: () => session?.block(),
		stop() {
			unloaded.abort();
			session?.stop();
		},
	};
}
