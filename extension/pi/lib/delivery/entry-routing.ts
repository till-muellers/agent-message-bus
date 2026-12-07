/**
 * Where a new inbox entry goes (`docs/design/arch/client.md` §3.2–§3.5): to a waiting `bus_wait`, into the held notice
 * of its thread while the session is busy, or to the host with its delivery class and the session's phase, from which
 * the host's adapter picks its own mechanism.
 */
import type { DeliveryClass, Entry } from "../bus/entry.ts";
import { parseDeliveryClass } from "../bus/entry.ts";
import { errorMessage } from "../bus/errors.ts";
import { type BusMessage, busMessage, noticeMessage } from "../render/details.ts";
import type { EnvelopeOptions } from "../render/envelope.ts";
import { isBusy, type SessionPhase } from "./delivery-class.ts";
import { createPostNotices, isPostNotice, NOTICE_WINDOW_MS, type PostNotices } from "./post-notices.ts";
import type { Waiters } from "./waiters.ts";

export interface RoutingDeps {
	/** The phase of the session right now. */
	phase(): SessionPhase;
	/** Hands the session message of one or more entries over to the host, with their class and the phase it was decided in. */
	handOver(message: BusMessage, cls: DeliveryClass, phase: SessionPhase): void;
	/** Reports a held notice the host refused. */
	warn(message: string): void;
	/** How the envelopes end; both hints on by default. */
	envelope?: EnvelopeOptions;
	/**
	 * A host without an interruptible tool: any entry handed over while a `bus_wait` waits, unless deferred, ends that wait
	 * with [] so the entry reaches the model right after the tool result (`specs/pi-adapter/analysis.md` §3.4).
	 */
	endWaitOnHandOver?: boolean;
}

export interface Routing {
	/** Routes an entry that was not handed over before. */
	route(entry: Entry): void;
	/** The held notices of the busy session's threads. */
	notices: PostNotices;
}

export function createRouting(deps: RoutingDeps, waiters: Waiters): Routing {
	const handOver = (entries: Entry[]): void => {
		const message = isPostNotice(entries[0]) ? noticeMessage(entries, deps.envelope) : busMessage(entries[0], deps.envelope);
		const cls = parseDeliveryClass(entries[0].class);
		deps.handOver(message, cls, deps.phase());
		if (deps.endWaitOnHandOver && cls !== "deferred") waiters.cancel();
	};
	const flush = (entries: Entry[]): void => {
		try {
			handOver(entries);
		} catch (error) {
			deps.warn(errorMessage(error));
		}
	};
	const notices = createPostNotices({ windowMs: NOTICE_WINDOW_MS, flush });
	const route = (entry: Entry): void => {
		if (waiters.take(entry)) return;
		// A post joins its thread's held notice even when the session went idle meanwhile, so the posts stay in order.
		if (isPostNotice(entry) && (isBusy(deps.phase()) || notices.holds(entry))) notices.hold(entry);
		else handOver([entry]);
	};
	return { route, notices };
}
