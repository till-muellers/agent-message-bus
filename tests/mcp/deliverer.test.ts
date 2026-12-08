/** The deliverer: one message at a time, in order, retried with backoff until it is handed over. */
import { describe, expect, test } from "bun:test";
import { type BusMessage, busMessage } from "../../extension/pi/lib/render/details.ts";
import { createDeliverer } from "../../extension/mcp/deliverer.ts";
import { entry } from "../fakes.ts";

/** A deliverer whose sends fail `failures[id]` times; with `stopOnRetry` the first retry wait stops it. */
function setup(failures: Record<number, number> = {}, stopOnRetry = false) {
	const sent: number[] = [];
	const delivered: number[][] = [];
	const sleeps: number[] = [];
	const logs: string[] = [];
	const controller = new AbortController();
	const left = { ...failures };
	const enqueue = createDeliverer({
		send: async (message: BusMessage) => {
			const id = message.details.entryIds[0];
			sent.push(id);
			if ((left[id] ?? 0) > 0) {
				left[id]--;
				throw new Error(`exit 1 for ${id}`);
			}
		},
		delivered: ids => void delivered.push([...ids]),
		log: message => void logs.push(message),
		sleep: async ms => {
			sleeps.push(ms);
			if (stopOnRetry) controller.abort();
		},
		signal: controller.signal,
	});
	return { sent, delivered, sleeps, logs, enqueue };
}

describe("createDeliverer", () => {
	test("sends the messages in order and reports each as delivered after it was sent", async () => {
		const { sent, delivered, enqueue } = setup();
		await Promise.all([enqueue(busMessage(entry(1))), enqueue(busMessage(entry(2)))]);
		expect(sent).toEqual([1, 2]);
		expect(delivered).toEqual([[1], [2]]);
	});

	test("a failed send is retried after 1 s doubling to 30 s; later messages wait for it", async () => {
		const { sent, delivered, sleeps, logs, enqueue } = setup({ 1: 7 });
		await Promise.all([enqueue(busMessage(entry(1))), enqueue(busMessage(entry(2)))]);
		expect(sent).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2]);
		expect(sleeps).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
		expect(delivered).toEqual([[1], [2]]);
		expect(logs[0]).toBe("delivering entry 1 failed: exit 1 for 1; retrying in 1 s");
	});

	test("a deliverer stopped while it waits to retry sends nothing more and reports nothing as delivered", async () => {
		const { sent, delivered, enqueue } = setup({ 1: 1 }, true);
		await Promise.all([enqueue(busMessage(entry(1))), enqueue(busMessage(entry(2)))]);
		expect(sent).toEqual([1]);
		expect(delivered).toEqual([]);
	});
});
