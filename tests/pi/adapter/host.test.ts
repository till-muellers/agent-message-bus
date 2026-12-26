/** A bus tool as pi registers and runs it (`specs/pi-adapter/pi-tools.feature` rules 2 and 4). */
import { describe, expect, test } from "bun:test";
import type { BusTool } from "../../../extension/client/index.ts";
import { busTools } from "../../../extension/client/session/tools.ts";
import { LEDGER_TOOLS } from "../../../extension/client/session/ledger.ts";
import { piTool } from "../../../extension/pi/adapter/host.ts";
import { SERVER_TOOLS } from "../../server-tools.ts";

const tools = (call: () => Promise<unknown>) => busTools(SERVER_TOOLS, LEDGER_TOOLS, { role: "member", envelope: { spaceInHints: false }, call });
const run = (tool: BusTool) => piTool(tool, "direct").execute("id", {}, undefined, undefined, undefined as never);

describe("the tools in pi", () => {
	test("the configured exposure applies to every tool", () => {
		const registered = tools(async () => null).map(tool => piTool(tool, "deferred"));
		expect(registered).toHaveLength(LEDGER_TOOLS.length);
		expect(new Set(registered.map(tool => tool.exposure))).toEqual(new Set(["deferred"]));
	});

	test("the text is the tool's content; an error is thrown, which pi reports to the model", async () => {
		const [ok] = tools(async () => ({ ok: true, receipts: [{ to: "worker-2", delivery: "live" }] }));
		expect((await run(ok!)).content).toEqual([{ type: "text", text: "Delivered to worker-2." }]);
		const [failing] = tools(async () => Promise.reject(new Error("no route")));
		await expect(run(failing!)).rejects.toThrow("no route");
	});
});
