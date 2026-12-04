/**
 * The inbox of one adapter runtime (`specs/pi-adapter/analysis.md` §4): one ledger, the stream that fills it, the acks
 * that follow consumption and what the local `bus_wait` waits with. pi has no interruptible tool, so the ledger ends a
 * waiting `bus_wait` itself when it hands another entry over. Each entry enters pi with the mechanism of `mechanisms.ts`
 * and is published on `agent-bus:entry`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { BusClient } from "../lib/bus/client.ts";
import type { ActiveCredentials } from "../lib/bus/credentials.ts";
import type { Entry } from "../lib/bus/entry.ts";
import { createAcker } from "../lib/delivery/acker.ts";
import type { BusEvents } from "../lib/delivery/bus-events.ts";
import { serverWait, type WaitDeps } from "../lib/delivery/bus-wait.ts";
import type { SessionPhase } from "../lib/delivery/delivery-class.ts";
import { createInboxLedger } from "../lib/delivery/inbox-ledger.ts";
import type { InboxLoopOptions } from "../lib/delivery/inbox-loop.ts";
import { createInboxRunner } from "../lib/delivery/inbox-runner.ts";
import { createSenderReach, participantsReader } from "../lib/delivery/sender-reach.ts";
import type { EnvelopeOptions } from "../lib/render/envelope.ts";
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
			forward: serverWait(client, getActive, reach, deps.notActive),
		},
	};
}
