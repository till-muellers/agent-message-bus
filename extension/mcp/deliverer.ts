/**
 * The deliverer: sends the messages handed over one at a time, in the order they came. A failed send is retried with
 * backoff (1 s doubling to 30 s) and holds back the later messages, so they stay in order and the inbox ack, which
 * covers every id up to the one it names, never passes an undelivered entry. A message counts as delivered only once
 * its send succeeded.
 */
import { errorMessage } from "../pi/lib/bus/errors.ts";
import type { BusMessage } from "../pi/lib/render/details.ts";

export interface DelivererDeps {
	/** Sends one message; rejects when it was not delivered. */
	send(message: BusMessage): Promise<void>;
	/** The entries of a message were delivered. */
	delivered(ids: readonly number[]): void;
	log(message: string): void;
	sleep(ms: number, signal: AbortSignal): Promise<void>;
	/** Stops the deliverer: nothing more is sent. */
	signal: AbortSignal;
}

const INITIAL_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;

/** Sends one message until it succeeds or the deliverer stops. */
async function deliverOne(message: BusMessage, deps: DelivererDeps): Promise<void> {
	const ids = message.details.entryIds;
	for (let delay = INITIAL_DELAY_MS; !deps.signal.aborted; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
		try {
			await deps.send(message);
			if (!deps.signal.aborted) deps.delivered(ids);
			return;
		} catch (error) {
			deps.log(`delivering entry ${ids.join(",")} failed: ${errorMessage(error)}; retrying in ${delay / 1000} s`);
		}
		await deps.sleep(delay, deps.signal);
	}
}

/** Queues a message behind the ones before it; resolves once it was delivered or the deliverer stopped. */
export function createDeliverer(deps: DelivererDeps): (message: BusMessage) => Promise<void> {
	let tail = Promise.resolve();
	return message => {
		tail = tail.then(() => deliverOne(message, deps));
		return tail;
	};
}
