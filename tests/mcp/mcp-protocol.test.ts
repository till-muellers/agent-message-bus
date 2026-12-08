/** The MCP methods the stdio server answers: initialize, ping and the tools. */
import { describe, expect, test } from "bun:test";
import { INVALID_PARAMS, METHOD_NOT_FOUND, RpcError } from "../../extension/mcp/jsonrpc.ts";
import { LATEST_PROTOCOL, mcpHandler, type McpServerDeps, type McpTool } from "../../extension/mcp/mcp-protocol.ts";

const TOOL: McpTool = { name: "bus_x", description: "X", inputSchema: { type: "object", properties: {} } };

function handler(calls: unknown[] = []) {
	const deps: McpServerDeps = {
		info: { name: "srv", version: "1.2.3" },
		tools: () => [TOOL],
		call: async (name, args) => {
			calls.push({ name, args });
			return { content: [{ type: "text", text: "ok" }] };
		},
	};
	return mcpHandler(deps);
}

describe("mcpHandler", () => {
	test("initialize keeps a protocol version it supports and offers the tools capability", async () => {
		expect(await handler()("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "c", version: "1" } })).toEqual({
			protocolVersion: "2025-03-26",
			capabilities: { tools: { listChanged: false } },
			serverInfo: { name: "srv", version: "1.2.3" },
		});
	});

	test("initialize answers an unknown protocol version with the latest it speaks", async () => {
		const result = (await handler()("initialize", { protocolVersion: "1999-01-01" })) as { protocolVersion: string };
		expect(result.protocolVersion).toBe(LATEST_PROTOCOL);
		expect(LATEST_PROTOCOL).toBe("2025-06-18");
	});

	test("ping answers an empty result, notifications nothing", async () => {
		expect(await handler()("ping", undefined)).toEqual({});
		expect(await handler()("notifications/initialized", undefined)).toBeUndefined();
		expect(await handler()("notifications/cancelled", { requestId: 1 })).toBeUndefined();
	});

	test("tools/list lists the tools", async () => {
		expect(await handler()("tools/list", {})).toEqual({ tools: [TOOL] });
	});

	test("tools/call runs the named tool with its arguments, {} when there are none", async () => {
		const calls: unknown[] = [];
		const run = handler(calls);
		expect(await run("tools/call", { name: "bus_x", arguments: { a: 1 } })).toEqual({ content: [{ type: "text", text: "ok" }] });
		await run("tools/call", { name: "bus_x" });
		expect(calls).toEqual([
			{ name: "bus_x", args: { a: 1 } },
			{ name: "bus_x", args: {} },
		]);
	});

	test("tools/call of an unknown tool or with malformed params is an invalid-params error", async () => {
		const run = handler();
		await expect(run("tools/call", { name: "bus_y" })).rejects.toEqual(new RpcError(INVALID_PARAMS, "unknown tool: bus_y"));
		await expect(run("tools/call", { name: "bus_x", arguments: [1] })).rejects.toEqual(new RpcError(INVALID_PARAMS, "tools/call needs a name and object arguments"));
	});

	test("any other method is not found", async () => {
		await expect(handler()("resources/list", {})).rejects.toEqual(new RpcError(METHOD_NOT_FOUND, "method not found: resources/list"));
	});
});
