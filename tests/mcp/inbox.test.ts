/** The MCP server's inbox: every streamed entry handed to the delivery, acked only once it was delivered, never twice. */
import { describe, expect, test } from "bun:test";
import { createClient } from "../../extension/pi/lib/bus/client.ts";
import type { BusMessage } from "../../extension/pi/lib/render/details.ts";
import { createMcpInbox } from "../../extension/mcp/inbox.ts";
import { callsTo, entry, errorResponse, fakeBus, type FakeBusOptions, frame, liveStream, noSleep, streamOf, until, URL_ } from "../fakes.ts";

function setup(options: FakeBusOptions, deliver: (message: BusMessage) => Promise<void>) {
	const bus = fakeBus(options);
	const logs: string[] = [];
	const inbox = createMcpInbox({
		client: createClient(bus.fetchFn),
		getActive: () => ({ url: URL_, token: "t" }),
		log: message => void logs.push(message),
		deliver,
		sleep: noSleep,
	});
	return { bus, logs, inbox };
}

const acks = (bus: ReturnType<typeof fakeBus>) => callsTo(bus, "/bus_inbox_ack").map(call => call.body);

describe("createMcpInbox", () => {
	test("a streamed entry is delivered as its envelope, then acked", async () => {
		const live = liveStream();
		const delivered: string[] = [];
		const { bus, inbox } = setup({ streams: [live.response] }, async message => {
			expect(acks(bus)).toEqual([]);
			delivered.push(message.content);
		});
		inbox.open();
		await live.opened;
		live.push(entry(1, { from: "lead", body: "hello" }));
		await until(() => acks(bus).length === 1);
		expect(acks(bus)).toEqual([{ upTo: 1 }]);
		expect(delivered).toEqual([expect.stringContaining("demo · direct · from lead\nhello\nReply: bus_send_direct {to: \"lead\"}.")]);
		inbox.stop();
	});

	test("a failed delivery is not acked; it is retried and acked once it succeeds", async () => {
		const live = liveStream();
		let failures = 2;
		const { bus, inbox } = setup({ streams: [live.response] }, async () => {
			if (failures-- > 0) throw new Error("exit 1");
		});
		inbox.open();
		await live.opened;
		live.push(entry(1));
		await until(() => acks(bus).length === 1);
		expect(failures).toBe(-1);
		expect(acks(bus)).toEqual([{ upTo: 1 }]);
		inbox.stop();
	});

	test("an entry the stream replays after a failed ack is never delivered twice", async () => {
		let ackFails = true;
		const delivered: number[] = [];
		const ack = () => {
			if (!ackFails) return Response.json({ result: { acked: 1 } });
			ackFails = false;
			return errorResponse(500, "internal", "internal error");
		};
		const { bus, logs, inbox } = setup(
			{ streams: [() => new Response(streamOf([frame(entry(1))])), () => new Response(streamOf([frame(entry(1)), frame(entry(2))]))], tools: { bus_inbox_ack: ack } },
			async message => void delivered.push(...message.details.entryIds),
		);
		inbox.open();
		await until(() => acks(bus).length === 2 && logs.some(log => log.includes("invalid token")));
		expect(delivered).toEqual([1, 2]);
		expect(acks(bus)).toEqual([{ upTo: 1 }, { upTo: 2 }]);
		inbox.stop();
	});
});
