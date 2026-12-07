/** The inbox ledger: delivery state and acks of one connection start (`client.md` §3.3–§3.5). */
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import type { Entry, EntryType } from "../../../../extension/pi/lib/bus/entry.ts";
import type { DeliveryClass } from "../../../../extension/pi/lib/bus/entry.ts";
import type { SessionPhase } from "../../../../extension/pi/lib/delivery/delivery-class.ts";
import { createInboxLedger, type InboxLedger } from "../../../../extension/pi/lib/delivery/inbox-ledger.ts";
import type { BusMessage } from "../../../../extension/pi/lib/render/details.ts";
import { entry } from "../../../fakes.ts";

/** A ledger whose phase can change, recording every message it hands over (with its class), every ack and warning. */
function ledger(initial: SessionPhase = "interactive-idle") {
	const messages: { message: BusMessage; cls: DeliveryClass }[] = [];
	const acks: number[] = [];
	const warnings: string[] = [];
	const state = { phase: initial, fail: false };
	const it = createInboxLedger({
		phase: () => state.phase,
		handOver: (message, cls) => {
			if (state.fail) throw new Error("the host refused the message");
			messages.push({ message, cls });
		},
		ack: async upTo => void acks.push(upTo),
		warn: message => void warnings.push(message),
	});
	const handed = () => messages.flatMap(m => m.message.details.entryIds);
	const notices = () => messages.map(m => [m.message.details.entryIds, m.cls]);
	return { it, messages, handed, notices, acks, state, warnings };
}

/** The stream delivers the entries with these ids. */
function stream(it: InboxLedger, ...ids: number[]): void {
	for (const id of ids) it.deliver(entry(id));
}

function post(id: number, threadId = 7, extra: Partial<Entry> = {}): Entry {
	return entry(id, { type: "thread_post", blackboard: "plan", threadId, threadTitle: "design", from: "peer", ...extra });
}

describe("the inbox ledger: ids arrive ascending and are acked once consumed in order", () => {
	test("the delivered entries are acked in order as model requests consume them", () => {
		const { it, acks } = ledger();
		stream(it, 1, 2);
		it.consumed([1]);
		it.consumed([2]);
		expect(acks).toEqual([1, 2]);
	});

	test("nothing is acked before the stream delivered an entry", () => {
		const { it, acks } = ledger();
		it.consumed([1]);
		expect(acks).toEqual([]);
	});

	test("an interrupt consumed before the older entries acks nothing until they are consumed", () => {
		const { it, acks } = ledger();
		stream(it, 1, 2);
		it.consumed([2]);
		expect(acks).toEqual([]);
		it.consumed([1]);
		expect(acks).toEqual([2]);
	});

	test("a hole holds the ack until it is filled", () => {
		const { it, acks } = ledger();
		stream(it, 1, 2, 3);
		it.consumed([1, 3]);
		it.consumed([3]);
		expect(acks).toEqual([1]);
		it.consumed([2]);
		expect(acks).toEqual([1, 3]);
	});

	test("duplicate and unknown ids change nothing", () => {
		const { it, acks } = ledger();
		stream(it, 1, 2);
		it.consumed([1, 1]);
		it.consumed([1]);
		it.consumed([99]);
		expect(acks).toEqual([1]);
		it.consumed([2]);
		expect(acks).toEqual([1, 2]);
	});

	test("an id the ascending stream skipped does not hold the ack", () => {
		const { it, acks } = ledger();
		stream(it, 1, 3);
		it.consumed([1, 3]);
		expect(acks).toEqual([3]);
	});

	test("a reconnect replays the unacked ids: the host gets each once and the ack moves once", () => {
		const { it, acks, handed } = ledger();
		stream(it, 1, 2);
		it.consumed([1]);
		stream(it, 1, 2);
		it.consumed([2]);
		expect(handed()).toEqual([1, 2]);
		expect(acks).toEqual([1, 2]);
	});

	test("one ledger per start: a new start hands the replayed entries over again, and the old start's ids hold none of its acks", () => {
		const old = ledger();
		stream(old.it, 1);
		const next = ledger();
		stream(next.it, 1, 2);
		next.it.consumed([1, 2]);
		expect(old.handed()).toEqual([1]);
		expect(next.handed()).toEqual([1, 2]);
		expect(next.acks).toEqual([2]);
		const switched = ledger();
		stream(switched.it, 5);
		switched.it.consumed([5]);
		expect(switched.acks).toEqual([5]);
	});

	test("handedUpTo resolves once every entry up to the id was handed over, false when the time ran out", async () => {
		const { it } = ledger();
		expect(await it.handedUpTo(2, 1)).toBe(false);
		const waiting = it.handedUpTo(2, 1000);
		stream(it, 1, 2);
		expect(await waiting).toBe(true);
		expect(await it.handedUpTo(1, 0)).toBe(true);
	});
});

describe("the inbox ledger: claims of a forwarded bus_wait", () => {
	test("claim returns the entries not handed over yet; the stream skips them afterwards but counts them handed over", async () => {
		const { it, handed, acks } = ledger();
		stream(it, 1);
		expect(it.claimFromServer([entry(1), entry(2)]).map(e => e.id)).toEqual([2]);
		stream(it, 2);
		expect(await it.handedUpTo(2, 0)).toBe(true);
		stream(it, 3);
		expect(handed()).toEqual([1, 3]);
		expect(acks).toEqual([]);
	});

	test("a claimed id is acked as soon as this start's stream delivers it, never before", () => {
		const { it, acks } = ledger();
		stream(it, 1);
		it.consumed([1]);
		it.claimFromServer([entry(2)]);
		expect(acks).toEqual([1]);
		stream(it, 2);
		expect(acks).toEqual([1, 2]);
	});

	test("a replayed id the host got is not acked on arrival; a claimed one waits for the older ids", () => {
		const { it, acks, handed } = ledger();
		stream(it, 1);
		it.claimFromServer([entry(2)]);
		stream(it, 1, 2);
		expect(handed()).toEqual([1]);
		expect(acks).toEqual([]);
		it.consumed([1]);
		expect(acks).toEqual([2]);
	});
});

describe("the inbox ledger: waiting bus_wait calls", () => {
	test("a waiter gets the next entry; the host does not, and it counts as consumed", async () => {
		const { it, handed, acks } = ledger();
		const wait = it.awaitEntry({}, 1000);
		stream(it, 1);
		expect((await wait).map(e => e.id)).toEqual([1]);
		expect(handed()).toEqual([]);
		expect(acks).toEqual([1]);
	});

	test("an entry the waiter does not want is handed over the normal way", async () => {
		const { it, handed } = ledger();
		const fromLead = it.awaitEntry({ from: "lead" }, 1000);
		it.deliver(entry(1, { from: "peer" }));
		it.deliver(entry(2, { from: "lead" }));
		expect((await fromLead).map(e => e.id)).toEqual([2]);
		expect(handed()).toEqual([1]);
	});

	test("a waiter can wait for one thread or for ids after a given one", async () => {
		const { it, handed } = ledger();
		const thread = it.awaitEntry({ threadId: 7 }, 1000);
		const after = it.awaitEntry({ after: 3 }, 1000);
		it.deliver(entry(2, { type: "thread_post", threadId: 6 }));
		it.deliver(entry(3, { type: "thread_post", threadId: 7 }));
		stream(it, 4);
		expect((await thread).map(e => e.id)).toEqual([3]);
		expect((await after).map(e => e.id)).toEqual([4]);
		expect(handed()).toEqual([2]);
	});

	test("a wait that runs out returns [] and the entry after it goes to the host", async () => {
		const { it, handed, acks } = ledger();
		expect(await it.awaitEntry({}, 1)).toEqual([]);
		stream(it, 1);
		expect(handed()).toEqual([1]);
		expect(acks).toEqual([]);
	});

	test("an aborted wait returns [] and takes nothing", async () => {
		const { it, handed } = ledger();
		const controller = new AbortController();
		const wait = it.awaitEntry({}, 60_000, controller.signal);
		controller.abort();
		expect(await wait).toEqual([]);
		stream(it, 1);
		expect(handed()).toEqual([1]);
		const aborted = new AbortController();
		aborted.abort();
		expect(await it.awaitEntry({}, 60_000, aborted.signal)).toEqual([]);
	});

	test("an entry already handed to the host is never returned, not even when a reconnect replays it", async () => {
		const { it, handed } = ledger();
		stream(it, 1);
		const wait = it.awaitEntry({}, 1);
		stream(it, 1);
		expect(await wait).toEqual([]);
		expect(handed()).toEqual([1]);
	});

	test("an entry a waiter took counts as handed over, so a replay does not reach the host", async () => {
		const { it, handed } = ledger();
		const wait = it.awaitEntry({}, 1000);
		stream(it, 1);
		await wait;
		stream(it, 1);
		expect(handed()).toEqual([]);
		expect(await it.handedUpTo(1, 0)).toBe(true);
	});
});

describe("the inbox ledger: blackboard notices", () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	test("while busy, 3 posts to one thread within the window become one notice with 3 entryIds, acked together", () => {
		const { it, messages, notices, acks } = ledger("interactive-busy");
		for (const id of [1, 2, 3]) it.deliver(post(id));
		expect(notices()).toEqual([]);
		jest.advanceTimersByTime(1500);
		expect(notices()).toEqual([[[1, 2, 3], "queue"]]);
		expect(messages[0].message.content.match(/<agent-bus-entry /g)?.length).toBe(3);
		it.consumed(messages[0].message.details.entryIds);
		expect(acks).toEqual([3]);
	});

	test("posts to different threads stay separate notices", () => {
		const { it, notices } = ledger("interactive-busy");
		it.deliver(post(1, 7));
		it.deliver(post(2, 8));
		jest.advanceTimersByTime(1500);
		expect(notices()).toEqual([
			[[1], "queue"],
			[[2], "queue"],
		]);
	});

	test("an idle session gets a post at once, as a notice", () => {
		const { it, messages, notices } = ledger("interactive-idle");
		it.deliver(post(1, 7, { body: Array.from({ length: 50 }, () => "x").join("\n") }));
		expect(notices()).toEqual([[[1], "queue"]]);
		expect(messages[0].message.content).toContain("30 more lines left out.");
	});

	test("a critical post is never held and is handed over in full", () => {
		const { it, messages, notices } = ledger("interactive-busy");
		const body = Array.from({ length: 50 }, () => "x").join("\n");
		it.deliver(post(1, 7, { critical: true, class: "interrupt", body }));
		expect(notices()).toEqual([[[1], "interrupt"]]);
		expect(messages[0].message.content).toContain(body);
	});

	test("a lifecycle notice of class deferred is handed over as deferred, not held", () => {
		const { it, notices } = ledger("interactive-busy");
		it.deliver(entry(1, { type: "thread_removed", threadId: 7, class: "deferred", body: undefined }));
		expect(notices()).toEqual([[[1], "deferred"]]);
	});

	test("a new entry type needs no client change: it is delivered by its class and acked once consumed", () => {
		const { it, notices, acks } = ledger("interactive-idle");
		it.deliver(entry(1, { type: "space_renamed" as string as EntryType, class: "deferred", body: "demo is now prod" }));
		expect(notices()).toEqual([[[1], "deferred"]]);
		it.consumed([1]);
		expect(acks).toEqual([1]);
	});

	test("held entries are returned at once by takeHeld, consumed, and never handed to the host afterwards", () => {
		const { it, notices, acks } = ledger("interactive-busy");
		it.deliver(post(1, 7));
		it.deliver(post(2, 8));
		expect(it.takeHeld({}).map(e => e.id)).toEqual([1, 2]);
		expect(acks).toEqual([2]);
		jest.advanceTimersByTime(1500);
		expect(notices()).toEqual([]);
	});

	test("a post to a thread whose notice is still held joins it, even when the session went idle meanwhile", () => {
		const { it, notices, state } = ledger("interactive-busy");
		it.deliver(post(1));
		state.phase = "interactive-idle";
		it.deliver(post(2));
		it.deliver(post(3, 8));
		expect(notices()).toEqual([[[3], "queue"]]);
		jest.advanceTimersByTime(1500);
		expect(notices()).toEqual([
			[[3], "queue"],
			[[1, 2], "queue"],
		]);
	});

	test("a waiting bus_wait takes a matching post before the hold, also while the session is busy", async () => {
		const { it, notices } = ledger("interactive-busy");
		const wait = it.awaitEntry({ threadId: 7 }, 1000);
		it.deliver(post(1));
		expect((await wait).map(e => e.id)).toEqual([1]);
		jest.advanceTimersByTime(1500);
		expect(notices()).toEqual([]);
	});

	test("stop drops the held notices unhanded and ends the waiting bus_wait calls with []", async () => {
		const { it, notices, acks } = ledger("interactive-busy");
		const wait = it.awaitEntry({ from: "nobody" }, 60_000);
		it.deliver(post(1));
		it.stop();
		expect(await wait).toEqual([]);
		jest.advanceTimersByTime(1500);
		expect(notices()).toEqual([]);
		expect(acks).toEqual([]);
	});

	test("a notice the host refuses is warned, not thrown from the timer", () => {
		const { it, state, warnings } = ledger("interactive-busy");
		it.deliver(post(1));
		state.fail = true;
		jest.advanceTimersByTime(1500);
		expect(warnings).toEqual(["the host refused the message"]);
	});
});

describe("the inbox ledger: host seams (`specs/pi-adapter/analysis.md` §3.4, §4.6)", () => {
	/** A ledger with the host options, recording the classes it hands over and its acks. */
	function hostLedger(options: { endWaitOnHandOver?: boolean; unseen?: (entry: Entry) => boolean }) {
		const handed: [number[], DeliveryClass][] = [];
		const acks: number[] = [];
		const it = createInboxLedger({
			phase: () => "interactive-busy",
			handOver: (message, cls) => void handed.push([message.details.entryIds, cls]),
			ack: async upTo => void acks.push(upTo),
			warn: () => {},
			...options,
		});
		return { it, handed, acks };
	}

	test("without an interruptible tool, another entry handed over ends the wait with [] and is still handed over", async () => {
		const { it, handed } = hostLedger({ endWaitOnHandOver: true });
		const wait = it.awaitEntry({ from: "lead" }, 60_000);
		it.deliver(entry(1, { from: "worker-2" }));
		expect(await wait).toEqual([]);
		expect(handed).toEqual([[[1], "queue"]]);
	});

	test("a deferred entry does not end the wait", async () => {
		const { it } = hostLedger({ endWaitOnHandOver: true });
		const wait = it.awaitEntry({ from: "lead" }, 60_000);
		it.deliver(entry(1, { from: "worker-2", type: "topic_closed", topic: "dev", class: "deferred", body: undefined }));
		it.deliver(entry(2));
		expect((await wait).map(e => e.id)).toEqual([2]);
	});

	test("an entry the host marks unseen is acked without being handed over", () => {
		const { it, handed, acks } = hostLedger({ unseen: e => e.id === 1 });
		it.deliver(entry(1));
		it.deliver(entry(2));
		expect(handed).toEqual([[[2], "queue"]]);
		expect(acks).toEqual([1]);
		it.consumed([2]);
		expect(acks).toEqual([1, 2]);
	});
});
