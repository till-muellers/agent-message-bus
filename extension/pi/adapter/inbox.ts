/**
 * The inbox of one adapter runtime (`specs/pi-adapter/analysis.md` §4): one ledger, the stream that fills it, the acks
 * that follow consumption and what the local `bus_wait` waits with. pi has no interruptible tool, so the ledger ends a
 * waiting `bus_wait` itself when it hands another entry over. Each entry enters pi with the mechanism of `mechanisms.ts`
 * and is published on `agent-bus:entry`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { BusClient } from "../../client/bus/client.ts";
import type { ActiveCredentials } from "../../client/bus/credentials.ts";
import type { Entry } from "../../client/bus/entry.ts";
import { createAcker } from "../../client/delivery/acker.ts";
import type { BusEvents } from "../../client/delivery/bus-events.ts";
import { serverWait, type WaitArgs, type WaitDeps } from "../../client/delivery/bus-wait.ts";
import type { SessionPhase } from "../../client/delivery/delivery-class.ts";
import { createInboxLedger } from "../../client/delivery/inbox-ledger.ts";
import type { InboxLoopOptions } from "../../client/delivery/inbox-loop.ts";
import { createInboxRunner } from "../../client/delivery/inbox-runner.ts";
import { createSenderReach, participantsReader } from "../../client/delivery/sender-reach.ts";
import type { EnvelopeOptions } from "../../client/render/envelope.ts";
import { piMechanism } from "./mechanisms.ts";

export interface PiInboxDeps {
	pi: Pick<ExtensionAPI, "sendMessage">;
	client: BusClient;
	getActive(): ActiveCredentials | undefined;
	/** The error a call without credentials fails with. */
	notActive(): Error;
	warn(message: string): void;
	phase(): SessionPhase;
	envelope: EnvelopeOptions;
	events: BusEvents;
	/** Entries consumed unseen (`staleTopicMessages: ack-unseen`). */
	unseen?(entry: Entry): boolean;
	/** The stream opened. */
	opened(): void;
	/** The server rejected the token: the stream stopped for good. */
	rejected(): void;
	sleep?: InboxLoopOptions["sleep"];
}

export interface PiInbox {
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

export function createPiInbox(deps: PiInboxDeps): PiInbox {
	const { client, getActive, warn, events } = deps;
	const ledger = createInboxLedger({
		phase: deps.phase,
		handOver: (message, cls, phase) => {
			const mechanism = piMechanism(cls, phase);
			deps.pi.sendMessage(message, mechanism);
			for (const entry of message.details.entries) events.entry(entry, mechanism.deliverAs);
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
			events.connection(state);
		},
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
