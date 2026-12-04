/** Bus activity on omp's extension event bus (`client.md` §3.6, `omp-parity/omp-events.feature`). */
import { describe, expect, test } from "bun:test";
import { announceInstance, answerCalls, CALL_CHANNEL, createBusEvents } from "../../../../extension/pi/lib/delivery/bus-events.ts";
import { entry, fakeEvents } from "../../../fakes.ts";

describe("the bus events", () => {
	test("a handed-over entry is published with its delivery mode", () => {
		const events = fakeEvents();
		const seen: unknown[] = [];
		events.on("agent-bus:entry", data => void seen.push(data));
		createBusEvents(events, () => ({}), () => {}).entry(entry(1), "aside");
		expect(seen).toEqual([{ entry: entry(1), deliverAs: "aside" }]);
	});

	test("a connection state is published with the agent name and space", () => {
		const events = fakeEvents();
		const seen: unknown[] = [];
		events.on("agent-bus:connection", data => void seen.push(data));
		const bus = createBusEvents(events, () => ({ agent: "worker", space: "demo" }), () => {});
		bus.connection("connected");
		bus.connection("logged-out");
		expect(seen).toEqual([
			{ state: "connected", agent: "worker", space: "demo" },
			{ state: "logged-out", agent: "worker", space: "demo" },
		]);
	});

	test("a listener that throws is logged and does not reach the publisher", () => {
		const events = fakeEvents();
		const warnings: string[] = [];
		events.on("agent-bus:entry", () => {
			throw new Error("listener broke");
		});
		expect(() => createBusEvents(events, () => ({}), m => void warnings.push(m)).entry(entry(1), "steer")).not.toThrow();
		expect(warnings).toEqual(["agent-bus:entry listener failed: listener broke"]);
	});
});

describe("the instance handshake", () => {
	test("the first copy on an event bus stays active; every later copy defers to it", () => {
		const events = fakeEvents();
		const first = announceInstance(events);
		const second = announceInstance(events);
		const third = announceInstance(events);
		expect([first.deferred(), second.deferred(), third.deferred()]).toEqual([false, true, true]);
	});

	test("copies on different event buses do not see each other", () => {
		expect([announceInstance(fakeEvents()).deferred(), announceInstance(fakeEvents()).deferred()]).toEqual([false, false]);
	});
});

describe("the call channel (`specs/pi-adapter/pi-companions.feature` rule 3)", () => {
	test("a call is run with its tool and arguments and settles the caller's promise", async () => {
		const events = fakeEvents();
		const runs: unknown[] = [];
		answerCalls(events, async (tool, args) => {
			runs.push([tool, args]);
			return { ok: true };
		});
		const { promise, resolve, reject } = Promise.withResolvers<unknown>();
		events.emit(CALL_CHANNEL, { tool: "bus_subscribe_topic", args: { topic: "dev" }, resolve, reject });
		expect(await promise).toEqual({ ok: true });
		expect(runs).toEqual([["bus_subscribe_topic", { topic: "dev" }]]);
	});

	test("a failing run rejects the caller's promise with an Error", async () => {
		const events = fakeEvents();
		answerCalls(events, async () => Promise.reject("unavailable"));
		const { promise, resolve, reject } = Promise.withResolvers<unknown>();
		events.emit(CALL_CHANNEL, { tool: "bus_send_direct", resolve, reject });
		await expect(promise).rejects.toThrow("unavailable");
	});

	test("a malformed request is ignored and the unsubscribe stops answering", () => {
		const events = fakeEvents();
		let runs = 0;
		const stop = answerCalls(events, async () => void runs++);
		events.emit(CALL_CHANNEL, { tool: 3 });
		stop();
		events.emit(CALL_CHANNEL, { tool: "bus_list_topics", resolve: () => {}, reject: () => {} });
		expect(runs).toBe(0);
	});
});
