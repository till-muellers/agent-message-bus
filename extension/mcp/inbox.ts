/**
 * The inbox of the MCP server (`pi/lib/delivery/`): the agent's inbox stream fills one inbox ledger, which hands every
 * new entry over as its envelope; the deliverer sends it with the delivery command, and only a delivered entry counts as
 * consumed, which moves the ledger's ack. A replayed entry the ledger already handed over is skipped, so an entry is
 * delivered once per process. The server delivers whenever an entry arrives: there is no busy phase to hold posts in.
 */
import { BusError, type BusClient } from "../pi/lib/bus/client.ts";
import type { ActiveCredentials } from "../pi/lib/bus/credentials.ts";
import { createAcker } from "../pi/lib/delivery/acker.ts";
import { createInboxLedger } from "../pi/lib/delivery/inbox-ledger.ts";
import type { InboxLoopOptions } from "../pi/lib/delivery/inbox-loop.ts";
import { createInboxRunner } from "../pi/lib/delivery/inbox-runner.ts";
import { createSenderReach, participantsReader } from "../pi/lib/delivery/sender-reach.ts";
import type { BusMessage } from "../pi/lib/render/details.ts";
import { createDeliverer } from "./deliverer.ts";

export interface McpInboxDeps {
	client: BusClient;
	getActive(): ActiveCredentials | undefined;
	log(message: string): void;
	/** Sends one message; rejects when it was not delivered. */
	deliver(message: BusMessage): Promise<void>;
	sleep: NonNullable<InboxLoopOptions["sleep"]>;
	/** The server rejected the token: the stream stopped for good. */
	onRejected?(): void;
}

export interface McpInbox {
	open(): void;
	stop(): void;
}

export function createMcpInbox(deps: McpInboxDeps): McpInbox {
	const { client, getActive, log, sleep } = deps;
	const stopped = new AbortController();
	const ledger = createInboxLedger({
		phase: () => "interactive-idle",
		handOver: message => void enqueue(message),
		warn: log,
		ack: createAcker({ client, getActive, warn: log }),
		envelope: { spaceInHints: false },
	});
	const enqueue = createDeliverer({ send: deps.deliver, delivered: ids => ledger.consumed(ids), log, sleep, signal: stopped.signal });
	const reach = createSenderReach({ participants: participantsReader(client, getActive, () => new BusError("unavailable", "not connected to the bus")) });
	const runner = createInboxRunner({ client, getActive, warn: log, sleep, prepare: reach.mark, onState: state => log(`inbox ${state}`), onRejected: deps.onRejected });
	return {
		open: () => runner.start(ledger),
		stop() {
			stopped.abort();
			runner.stop();
		},
	};
}
