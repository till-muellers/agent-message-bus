/**
 * The inbox of one bus session: one ledger, the stream that fills it, the acks that follow consumption and what the
 * local `bus_wait` waits with. The ledger ends a waiting `bus_wait` itself when it hands another entry over, because a
 * harness may deliver nothing while a tool runs.
 */
import type { BusClient } from "../bus/client.ts";
import type { ActiveCredentials } from "../bus/credentials.ts";
import type { Entry } from "../bus/entry.ts";
import { createAcker } from "../delivery/acker.ts";
import type { ConnectionState } from "../delivery/bus-events.ts";
import { serverWait, type WaitArgs, type WaitDeps } from "../delivery/bus-wait.ts";
import { createInboxLedger } from "../delivery/inbox-ledger.ts";
import type { InboxLoopOptions } from "../delivery/inbox-loop.ts";
import { createInboxRunner } from "../delivery/inbox-runner.ts";
import { createSenderReach, participantsReader } from "../delivery/sender-reach.ts";
import type { EnvelopeOptions } from "../render/envelope.ts";
import type { BusHost } from "./host.ts";

export interface SessionInboxDeps {
	host: Pick<BusHost, "phase" | "handOver" | "entry">;
	client: BusClient;
	getActive(): ActiveCredentials | undefined;
	/** The error a call without credentials fails with. */
	notActive(): Error;
	warn(message: string): void;
	/** Another session holds the inbox stream; the text says which agent's. */
	conflict(warning: string): void;
	envelope: EnvelopeOptions;
	/** The stream opened, another session holds it, or it is tried again. */
	connection(state: ConnectionState): void;
	/** Entries consumed unseen (`staleTopicMessages: ack-unseen`). */
	unseen?(entry: Entry): boolean;
	/** The stream opened. */
	opened(): void;
	/** The server rejected the token: the stream stopped for good. */
	rejected(): void;
	sleep?: InboxLoopOptions["sleep"];
}

export interface SessionInbox {
	open(): void;
	stop(): void;
	/** A model request carried these entries. */
	consume(ids: readonly number[]): void;
	wait: WaitDeps;
}

/** The longest single server `bus_wait`: shorter than the idle timeouts of Node's fetch and of proxies on the way. */
const SLICE_SECONDS = 20;
/** The transport outlives a slice's wait by this margin. */
const SLICE_MARGIN_MS = 10_000;

/**
 * The server's `bus_wait` in slices of at most 20 s until the call's deadline, so no request idles longer than a
 * slice; the first slice that brings entries (or anything but an empty list) ends it.
 */
export function slicedForward(forward: WaitDeps["forward"], now: () => number = Date.now): WaitDeps["forward"] {
	return async (args, _timeoutMs, signal) => {
		const deadline = now() + (args.timeoutSeconds ?? 30) * 1000;
		for (;;) {
			const seconds = Math.min(SLICE_SECONDS, Math.ceil((deadline - now()) / 1000));
			const slice: WaitArgs = { ...args, timeoutSeconds: seconds };
			const result = await forward(slice, seconds * 1000 + SLICE_MARGIN_MS, signal);
			if (!Array.isArray(result) || result.length > 0 || deadline - now() < 1000) return result;
		}
	};
}

export function createSessionInbox(deps: SessionInboxDeps): SessionInbox {
	const { host, client, getActive, warn } = deps;
	const ledger = createInboxLedger({
		phase: () => host.phase(),
		handOver: (message, cls, phase) => {
			const deliverAs = host.handOver(message, cls, phase);
			for (const entry of message.details.entries) host.entry(entry, deliverAs);
		},
		warn,
		ack: createAcker({ client, getActive, warn }),
		envelope: deps.envelope,
		endWaitOnHandOver: true,
		unseen: deps.unseen,
	});
	const reach = createSenderReach({ participants: participantsReader(client, getActive, deps.notActive) });
	const runner = createInboxRunner({
		client,
		getActive,
		warn,
		sleep: deps.sleep,
		prepare: reach.mark,
		onState: state => {
			if (state === "connected") deps.opened();
			deps.connection(state);
		},
		onConflict: deps.conflict,
		onRejected: deps.rejected,
	});
	return {
		open: () => runner.start(ledger),
		stop: runner.stop,
		consume: ids => ledger.consumed(ids),
		wait: {
			source: () => (runner.isOpen() ? ledger : undefined),
			claims: ledger,
			forward: slicedForward(serverWait(client, getActive, reach, deps.notActive)),
		},
	};
}
