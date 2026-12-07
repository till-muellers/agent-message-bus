/** The bus tools as pi tools (`specs/pi-adapter/pi-tools.feature` rules 1-4). */
import { describe, expect, test } from "bun:test";
import { LEDGER_TOOLS, type LedgerTool } from "../../../extension/pi/adapter/ledger.ts";
import { type BusToolDeps, busTools, modelSchema } from "../../../extension/pi/adapter/tools.ts";
import type { RemoteTool } from "../../../extension/pi/lib/bus/client.ts";
import type { JsonSchema } from "../../../extension/pi/lib/bus/json-schema.ts";

const SEND: JsonSchema = {
	type: "object",
	properties: { body: { type: "string" }, space: { type: "string" }, to: { type: "string" }, critical: { type: "boolean" } },
	required: ["body", "space", "to"],
	additionalProperties: false,
};
const WAIT: JsonSchema = {
	type: "object",
	properties: { after: { type: "integer" }, from: { type: "string" }, threadId: { type: "integer" }, timeoutSeconds: { type: "integer" } },
	additionalProperties: false,
};

const remote = (name: string, inputSchema: JsonSchema = SEND): RemoteTool => ({ name, description: `server ${name}`, inputSchema });
const SERVED = [...LEDGER_TOOLS.map(name => remote(name, name === "bus_wait" ? WAIT : SEND)), remote("bus_revoke_member"), remote("bus_inbox_ack"), remote("bus_inbox_read")];

function deps(overrides: Partial<BusToolDeps> = {}): BusToolDeps {
	return { exposure: "direct", role: "member", envelope: { spaceInHints: false }, call: async () => ({ ok: true }), ...overrides };
}

describe("registration", () => {
	test("the default set is the ledger, without inbox, management or spawn tools", () => {
		expect(busTools(SERVED, LEDGER_TOOLS, deps()).map(tool => tool.name)).toEqual(LEDGER_TOOLS);
	});

	test("the configuration narrows the set, in the ledger's order", () => {
		expect(busTools(SERVED, ["bus_wait", "bus_send_direct"], deps()).map(tool => tool.name)).toEqual(["bus_send_direct", "bus_wait"]);
	});

	test("a tool the server does not serve is not registered", () => {
		const older = SERVED.filter(tool => tool.name !== "bus_list_topic_subscribers");
		const names = busTools(older, LEDGER_TOOLS, deps()).map(tool => tool.name);
		expect(names).not.toContain("bus_list_topic_subscribers");
		expect(names).toHaveLength(LEDGER_TOOLS.length - 1);
	});

	test("the configured exposure applies to every tool", () => {
		expect(new Set(busTools(SERVED, LEDGER_TOOLS, deps({ exposure: "deferred" })).map(tool => tool.exposure))).toEqual(new Set(["deferred"]));
	});
});

describe("the space is fixed by the configuration and never part of a schema", () => {
	test("a member's send schema has neither space nor critical", () => {
		expect(modelSchema(SEND, "member")).toEqual({ type: "object", properties: { body: { type: "string" }, to: { type: "string" } }, required: ["body", "to"], additionalProperties: false });
	});

	test("a leader's keeps the optional critical flag", () => {
		const schema = modelSchema(SEND, "leader");
		expect(Object.keys(schema.properties ?? {})).toEqual(["body", "to", "critical"]);
		expect(schema.required).toEqual(["body", "to"]);
	});

	test("bus_wait keeps timeoutSeconds, from and threadId, never the cursor, and has the extension's description", () => {
		const wait = busTools(SERVED, ["bus_wait"], deps())[0];
		expect(Object.keys((wait.parameters as unknown as JsonSchema).properties ?? {})).toEqual(["from", "threadId", "timeoutSeconds"]);
		expect(wait.description).toStartWith("Waits for an inbox entry instead of ending your turn");
	});
});

describe("results", () => {
	const execute = async (tool: LedgerTool, call: BusToolDeps["call"], params: Record<string, unknown> = {}) => {
		const [definition] = busTools(SERVED, [tool], deps({ call }));
		return definition.execute("id", params, undefined, undefined, undefined as never);
	};

	test("a send result reads as the core's receipt", async () => {
		const result = await execute("bus_send_direct", async () => ({ ok: true, receipts: [{ to: "worker-2", delivery: "live" }] }), { to: "worker-2", body: "x" });
		expect(result.content).toEqual([{ type: "text", text: "Delivered to worker-2." }]);
	});

	test("a bus error passes through as <code>: <message>", async () => {
		const { BusError } = await import("../../../extension/pi/lib/bus/client.ts");
		const failing = async () => Promise.reject(new BusError("invalid", "cannot send a direct message to yourself"));
		await expect(execute("bus_send_direct", failing, { to: "worker-1", body: "x" })).rejects.toThrow("invalid: cannot send a direct message to yourself");
	});

	test("bus_wait returns entries as envelopes without the space in the reply hint", async () => {
		const entry = { id: 1, space: "demo", type: "direct_message", from: "lead", critical: false, body: "go", createdAt: "2026-11-08T10:00:00Z" };
		const result = await execute("bus_wait", async () => [entry]);
		expect(result.content[0]).toEqual({ type: "text", text: expect.stringContaining('Reply: bus_send_direct {to: "lead"}.') });
	});
});

describe("approval hints", () => {
	test.each([
		["bus_list_topics", { readOnlyHint: true }],
		["bus_list_topic_subscribers", { readOnlyHint: true }],
		["bus_list_participants", { readOnlyHint: true }],
		["bus_space_overview", { readOnlyHint: true }],
		["bus_wait", { readOnlyHint: true }],
		["bus_send_direct", { readOnlyHint: false, destructiveHint: false, openWorldHint: true }],
		["bus_send_topic", { readOnlyHint: false, destructiveHint: false, openWorldHint: true }],
		["bus_create_topic", { readOnlyHint: false, destructiveHint: false, openWorldHint: true }],
		["bus_subscribe_topic", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
		["bus_unsubscribe_topic", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
		["bus_close_topic", { readOnlyHint: false, destructiveHint: true }],
	] as const)("%s has %o", (tool, annotations) => {
		expect(busTools(SERVED, [tool], deps())[0].annotations).toEqual(annotations);
	});
});
