/** The bus session of one setup of the plugin: `start` begins it, once, and the model requests tell it what was read. */
import type { Context } from "@opencode/plugin/promise/plugin";
import { type BusConfig, type BusSession, type BusSessionDeps, createBusSession, createClient, errorMessage } from "../../client/index.ts";
import { createOpencodeHost, type OpencodeHost } from "./host.ts";
import { createInOrder } from "./in-order.ts";
import type { FolderState } from "./process-state.ts";
import { registerRpc } from "./rpc.ts";
import { followRuns } from "./runs.ts";

export interface ConnectionDeps extends Pick<BusSessionDeps, "fetchFn" | "sleep" | "now"> {
	ctx: Context;
	/** Undefined while the plugin is not configured: it answers the RPC and never connects. */
	config: BusConfig | undefined;
	folder: FolderState;
	callLimitMs: number;
	report(message: string): void;
}

export interface BusConnection {
	/** Connects as the agent of the own session, which is known by then. */
	start(): void;
	/** A model request carried these entries. */
	read(ids: readonly number[]): void;
	/** The agent-bus-context block for a model request. */
	block(): string | undefined;
	stop(): void;
}

/** Resolves once the plugin RPC answers. */
export async function createConnection({ ctx, config, folder, callLimitMs, report, ...io }: ConnectionDeps): Promise<BusConnection> {
	const unloaded = new AbortController();
	const inOrder = createInOrder(unloaded.signal);
	const runs = followRuns(ctx, error => report(`no longer sees when a run starts or ends: ${errorMessage(error)}`));
	const own = () => folder.session!;
	const read = new Set<number>();
	let host: OpencodeHost | undefined;
	let session: BusSession | undefined;
	// After a restart the model can read an entry from opencode's own inbox before the bus sends it again, and the bus
	// session acknowledges only what it was sent.
	const replayed = (id: number) => {
		if (read.has(id)) session?.consume([id]);
	};
	const rpc = await registerRpc(ctx, { config, session: () => session, tools: () => host?.tools(), settled: inOrder.settled, callLimitMs });

	return {
		start() {
			if (!config || session) return;
			host = createOpencodeHost({ ctx, config, session: own, busy: () => runs.has(own()), rpc, inOrder, replayed, report });
			session = createBusSession({ ...io, config, client: createClient(io.fetchFn), state: folder, host });
		},
		read(ids) {
			for (const id of ids) read.add(id);
			session?.consume(ids);
		},
		block: () => session?.block(),
		stop() {
			unloaded.abort();
			session?.stop();
		},
	};
}
