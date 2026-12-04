import { describe, expect, test } from "bun:test";
import type { BusError } from "../../../../extension/pi/lib/bus/client.ts";
import { createClient } from "../../../../extension/pi/lib/bus/client.ts";
import { runInboxLoop } from "../../../../extension/pi/lib/delivery/inbox-loop.ts";
import type { Entry } from "../../../../extension/pi/lib/bus/entry.ts";
import { callsTo, entry, errorResponse, fakeBus, frame, streamOf, type ToolHandler, URL_ } from "../../../fakes.ts";

const conflict = () => errorResponse(409, "conflict", "agent w already has an active inbox stream");

/** Runs the loop against a fake bus until its scripted streams run out; records deliveries, errors, conflicts and waits. */
async function runLoop(streams: (() => Response)[], tools: Record<string, ToolHandler> = {}, signal = new AbortController().signal) {
	const bus = fakeBus({ streams, tools });
	const delivered: number[] = [];
	const errors: string[] = [];
	const conflicts: string[] = [];
	const delays: number[] = [];
	const open: boolean[] = [];
	await runInboxLoop({
		client: createClient(bus.fetchFn),
		getActive: () => ({ url: URL_, token: "tok" }),
		signal,
		sink: { deliver: (e: Entry) => void delivered.push(e.id) },
		onError: error => void errors.push(error.message),
		onConflict: async (error: BusError) => void conflicts.push(error.code),
		onStream: isOpen => void open.push(isOpen),
		sleep: async ms => void delays.push(ms),
	});
	return { bus, delivered, errors, conflicts, delays, open };
}

describe("runInboxLoop", () => {
	test("delivers in order, reconnects, and stops on 401; the ack waits for the consumption", async () => {
		const { bus, delivered, errors } = await runLoop([
			() => new Response(streamOf([": ping\n\n", frame(entry(1)), frame(entry(2, { class: "interrupt" }))])),
			() => new Response(streamOf([frame(entry(3))])),
		]);
		expect(delivered).toEqual([1, 2, 3]);
		expect(callsTo(bus, "/bus_inbox_ack")).toEqual([]);
		expect(errors).toEqual(["invalid token"]);
	});

	test("retries other errors with doubling backoff capped at 30s", async () => {
		const boom = () => errorResponse(500, "internal", "boom");
		const { delays, errors } = await runLoop([boom, boom, boom, boom, boom, boom, () => errorResponse(403, "forbidden", "admin")]);
		expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000]);
		expect(errors.at(-1)).toBe("admin");
	});

	test("returns immediately when aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const { bus } = await runLoop([], {}, controller.signal);
		expect(bus.calls).toHaveLength(0);
	});

	test("a stream that opens without frames still ends the conflict streak", async () => {
		const { conflicts } = await runLoop([conflict, () => new Response(streamOf([": ping\n\n"])), conflict]);
		expect(conflicts).toEqual(["conflict", "conflict"]);
	});

	test("a 409 conflict is reported once per streak, retried with backoff, and a successful open resets the streak", async () => {
		const { delivered, errors, conflicts, delays } = await runLoop([conflict, conflict, () => new Response(streamOf([frame(entry(1))])), conflict]);
		expect(delivered).toEqual([1]);
		expect(conflicts).toEqual(["conflict", "conflict"]);
		expect(delays).toEqual([1000, 2000, 1000, 2000]);
		expect(errors).toEqual(["invalid token"]);
	});

	test("the stream is reported open while it is read and closed when it ends; a refused open reports nothing", async () => {
		const { open } = await runLoop([() => new Response(streamOf([frame(entry(1))])), conflict, () => new Response(streamOf([]))]);
		expect(open).toEqual([true, false, true, false]);
	});

	test("401 and 403 stay fatal", async () => {
		for (const [status, code] of [
			[401, "unauthenticated"],
			[403, "forbidden"],
		] as const) {
			const { bus, delivered } = await runLoop([() => errorResponse(status, code, "no"), () => new Response(streamOf([frame(entry(1))]))]);
			expect({ code, delivered, opens: bus.calls.length }).toEqual({ code, delivered: [], opens: 1 });
		}
	});

	test("every entry is prepared before the sink gets it, in stream order even when an earlier one takes longer", async () => {
		const bus = fakeBus({ streams: [() => new Response(streamOf([frame(entry(1)), frame(entry(2))]))] });
		const delivered: Entry[] = [];
		await runInboxLoop({
			client: createClient(bus.fetchFn),
			getActive: () => ({ url: URL_, token: "tok" }),
			signal: new AbortController().signal,
			sink: { deliver: e => void delivered.push(e) },
			prepare: async e => {
				// The first entry resolves several microtasks after the second would.
				if (e.id === 1) for (let tick = 0; tick < 5; tick++) await Promise.resolve();
				return { ...e, senderNotJoined: true };
			},
			onError: () => {},
			onConflict: () => {},
			onStream: () => {},
			sleep: async () => {},
		});
		expect(delivered.map(e => [e.id, e.senderNotJoined])).toEqual([
			[1, true],
			[2, true],
		]);
	});
});

