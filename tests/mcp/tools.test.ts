/** The bus tools the MCP server offers: their list, the space filled in, and their result texts. */
import { describe, expect, test } from "bun:test";
import { BusError } from "../../extension/pi/lib/bus/client.ts";
import { busTools, createToolRunner, type ToolRunnerDeps } from "../../extension/mcp/tools.ts";
import { entry } from "../fakes.ts";

const names = (delivery: boolean) => busTools({ delivery, descriptions: {} }).map(tool => tool.name);

function runner(answer: (tool: string, args: Record<string, unknown>) => unknown, delivery = true) {
	const calls: { tool: string; args: Record<string, unknown> }[] = [];
	const deps: ToolRunnerDeps = {
		space: "demo",
		callBus: async (tool, args) => {
			calls.push({ tool, args });
			return answer(tool, args);
		},
	};
	return { calls, run: createToolRunner(busTools({ delivery, descriptions: {} }), deps) };
}

const text = (result: { content: { text: string }[] }) => result.content.map(block => block.text).join("\n");

describe("busTools", () => {
	test("with delivery: send, read and participants; the ack only without delivery", () => {
		expect(names(true)).toEqual(["bus_send_direct", "bus_inbox_read", "bus_list_participants"]);
		expect(names(false)).toEqual(["bus_send_direct", "bus_inbox_read", "bus_inbox_ack", "bus_list_participants"]);
	});

	test("every tool has an object schema without space, and annotations", () => {
		for (const tool of busTools({ delivery: false, descriptions: {} })) {
			expect(tool.inputSchema.type).toBe("object");
			expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("space");
			expect(tool.annotations).toBeDefined();
		}
	});

	test("a configured description replaces the tool's own", () => {
		const tools = busTools({ delivery: true, descriptions: { bus_send_direct: "Message a colleague." } });
		expect(tools.find(tool => tool.name === "bus_send_direct")?.description).toBe("Message a colleague.");
		expect(tools.find(tool => tool.name === "bus_inbox_read")?.description).not.toBe("Message a colleague.");
	});

	test("the read tool says whether entries also arrive by themselves", () => {
		const read = (delivery: boolean) => busTools({ delivery, descriptions: {} }).find(tool => tool.name === "bus_inbox_read")?.description ?? "";
		expect(read(true)).toContain("delivered to you by themselves");
		expect(read(false)).toContain("bus_inbox_ack");
	});
});

describe("createToolRunner", () => {
	test("bus_send_direct sends in the configured space, only with its own arguments, and reads as a receipt", async () => {
		const { calls, run } = runner(() => ({ ok: true, receipts: [{ to: "lead", delivery: "queued" }] }));
		const result = await run.call("bus_send_direct", { to: "lead", body: "hi", space: "elsewhere", critical: true });
		expect(calls).toEqual([{ tool: "bus_send_direct", args: { to: "lead", body: "hi", space: "demo" } }]);
		expect(result).toEqual({ content: [{ type: "text", text: "Queued for lead; it is not connected right now." }] });
	});

	test("bus_inbox_read reads without a space and shows the entries as envelopes with the newest id", async () => {
		const { calls, run } = runner(() => [entry(4), entry(5, { from: "boss" })], false);
		const result = await run.call("bus_inbox_read", { after: 3 });
		expect(calls).toEqual([{ tool: "bus_inbox_read", args: { after: 3 } }]);
		expect(text(result)).toContain("demo · direct · from boss\nbody 5\nReply: bus_send_direct {to: \"boss\"}.");
		expect(text(result)).toEndWith("Entries up to id 5. Acknowledge them with bus_inbox_ack {upTo: 5} once handled.");
	});

	test("with delivery the read result names no ack", async () => {
		const { run } = runner(() => [entry(5)]);
		expect(text(await run.call("bus_inbox_read", {}))).toEndWith("Entries up to id 5.");
	});

	test("an empty inbox says so", async () => {
		const { run } = runner(() => []);
		expect(text(await run.call("bus_inbox_read", {}))).toBe("No entries are waiting.");
	});

	test("bus_list_participants asks in the configured space and answers JSON", async () => {
		const list = [{ name: "lead", role: "leader", connected: true }];
		const { calls, run } = runner(() => list);
		expect(text(await run.call("bus_list_participants", {}))).toBe(JSON.stringify(list));
		expect(calls).toEqual([{ tool: "bus_list_participants", args: { space: "demo" } }]);
	});

	test("bus_inbox_ack acknowledges up to an id", async () => {
		const { calls, run } = runner(() => ({ acked: 2 }), false);
		expect(text(await run.call("bus_inbox_ack", { upTo: 9 }))).toBe('{"acked":2}');
		expect(calls).toEqual([{ tool: "bus_inbox_ack", args: { upTo: 9 } }]);
	});

	test("a failed call is an error result reading <code>: <message>", async () => {
		const { run } = runner(() => {
			throw new BusError("not_found", "no participant lead");
		});
		expect(await run.call("bus_send_direct", { to: "lead", body: "x" })).toEqual({ content: [{ type: "text", text: "not_found: no participant lead" }], isError: true });
	});

	test("lists the tools it runs", () => {
		expect(runner(() => null).run.list.map(tool => tool.name)).toEqual(names(true));
	});
});
