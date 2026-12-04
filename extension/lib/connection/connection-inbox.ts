/**
 * The inbox side of the connection: the inbox ledger of the current connection start, the stream that fills it,
 * the status line of the handed-over posts and what the local `bus_wait` waits with (`docs/design/arch/client.md` §3).
 * Each connection start begins with a new ledger: what the last start handed over or left pending is forgotten, and so
 * are the participants the sender reach knew.
 */
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { BusClient } from "../../pi/lib/bus/client.ts";
import type { ActiveCredentials } from "../../pi/lib/bus/credentials.ts";
import { NOT_LOGGED_IN } from "../../pi/lib/bus/errors.ts";
import { createAcker } from "../../pi/lib/delivery/acker.ts";
import type { BusEvents } from "../../pi/lib/delivery/bus-events.ts";
import { phaseOf } from "../../pi/lib/delivery/delivery-class.ts";
import { mechanismFor } from "../delivery/delivery-class.ts";
import { createInboxLedger, type InboxLedger } from "../../pi/lib/delivery/inbox-ledger.ts";
import type { InboxLoopOptions } from "../../pi/lib/delivery/inbox-loop.ts";
import { createInboxRunner } from "../../pi/lib/delivery/inbox-runner.ts";
import { createSenderReach, participantsReader } from "../../pi/lib/delivery/sender-reach.ts";
import { serverWait, type WaitDeps } from "../../pi/lib/delivery/bus-wait.ts";
import { createUnreadPosts, type UnreadPosts } from "../render/status-line.ts";
import type { SessionView } from "./session-view.ts";

export interface ConnectionInboxDeps {
	pi: Pick<ExtensionAPI, "sendMessage">;
	client: BusClient;
	view: SessionView;
	warn(message: string): void;
	sleep?: InboxLoopOptions["sleep"];
	/** Where handed-over entries and connection changes are published for other extensions. */
	events?: BusEvents;
}

export interface ConnectionInbox {
	/** The inbox ledger of the current connection start. */
	ledger(): InboxLedger;
	/** Marks entries consumed in the current start's ledger. */
	consume(ids: readonly number[]): void;
	/** What the local `bus_wait` waits with. */
	wait: WaitDeps;
	/** Told when `bus_read_thread` read a thread: its posts leave the status line. */
	threadRead(space: string, threadId: number): void;
	/** A new connection start: stops the stream, begins a new ledger and clears the status line. */
	startOver(): void;
	/** Streams the inbox into the current ledger. */
	open(): void;
	/** Stops the stream; the held entries of the ledger are dropped unhanded. */
	stop(): void;
	/** Clears the status line: the posts were handed to an identity that is going away. */
	forgetPosts(): void;
}

/** Builds the ledger of one connection start: it hands entries to omp, the status line and the bus events. */
function ledgerFactory(deps: ConnectionInboxDeps, getActive: () => ActiveCredentials | undefined, unread: UnreadPosts): () => InboxLedger {
	const { pi, client, view, warn } = deps;
	const ack = createAcker({ client, getActive, warn });
	return () =>
		createInboxLedger({
			phase: () => phaseOf(view.mode, view.isIdle()),
			handOver: (message, cls, phase) => {
				const mechanism = mechanismFor(cls, phase);
				pi.sendMessage(message, mechanism);
				unread.add(message.details.entries);
				for (const entry of message.details.entries) deps.events?.entry(entry, mechanism.deliverAs);
			},
			warn,
			ack,
		});
}

export function createConnectionInbox(deps: ConnectionInboxDeps, getActive: () => ActiveCredentials | undefined): ConnectionInbox {
	const { client, view, warn } = deps;
	const unread = createUnreadPosts((key, text) => view.setStatus(key, text));
	const startLedger = ledgerFactory(deps, getActive, unread);
	let ledger = startLedger();
	const reach = createSenderReach({ participants: participantsReader(client, getActive, () => new Error(NOT_LOGGED_IN)) });
	const runner = createInboxRunner({ client, getActive, warn, sleep: deps.sleep, prepare: reach.mark, onState: deps.events?.connection });
	return {
		ledger: () => ledger,
		consume: ids => ledger.consumed(ids),
		wait: {
			source: () => (runner.isOpen() ? ledger : undefined),
			claims: { claimFromServer: entries => ledger.claimFromServer(entries) },
			forward: serverWait(client, getActive, reach, () => new Error(NOT_LOGGED_IN)),
		},
		threadRead: unread.read,
		startOver() {
			runner.stop();
			reach.forget();
			ledger = startLedger();
			unread.clear();
		},
		open: () => runner.start(ledger),
		stop: runner.stop,
		forgetPosts: unread.clear,
	};
}
