/** JSON-RPC 2.0 over newline-delimited JSON, the MCP stdio transport. */
import { describe, expect, test } from "bun:test";
import { INVALID_REQUEST, METHOD_NOT_FOUND, PARSE_ERROR, RpcError, serveJsonRpc, type Handler } from "../../extension/mcp/jsonrpc.ts";

async function* linesOf(lines: readonly string[]): AsyncGenerator<string> {
	yield* lines;
}

/** Serves `lines` to the end and returns every answer, parsed, in the order it was written. */
async function serve(lines: readonly string[], handle: Handler): Promise<unknown[]> {
	const written: string[] = [];
	await serveJsonRpc(linesOf(lines), line => written.push(line), handle);
	return written.map(line => JSON.parse(line));
}

const request = (id: number | string, method: string, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

describe("serveJsonRpc", () => {
	test("answers a request with its id and the handler's result", async () => {
		const answers = await serve([request(7, "echo", { a: 1 })], async (method, params) => ({ method, params }));
		expect(answers).toEqual([{ jsonrpc: "2.0", id: 7, result: { method: "echo", params: { a: 1 } } }]);
	});

	test("a handler's RpcError becomes the error of the answer; any other error is internal", async () => {
		const handle: Handler = async method => {
			if (method === "missing") throw new RpcError(METHOD_NOT_FOUND, "no such method");
			throw new Error("boom");
		};
		expect(await serve([request("a", "missing"), request("b", "broken")], handle)).toEqual([
			{ jsonrpc: "2.0", id: "a", error: { code: METHOD_NOT_FOUND, message: "no such method" } },
			{ jsonrpc: "2.0", id: "b", error: { code: -32603, message: "boom" } },
		]);
	});

	test("a notification is handled and never answered, not even when it fails", async () => {
		const seen: string[] = [];
		const handle: Handler = async method => {
			seen.push(method);
			throw new Error("ignored");
		};
		expect(await serve([JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })], handle)).toEqual([]);
		expect(seen).toEqual(["notifications/initialized"]);
	});

	test("a line that is no JSON is a parse error without id; blank lines are skipped", async () => {
		expect(await serve(["", "{nope", "  "], async () => null)).toEqual([{ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "parse error" } }]);
	});

	test("a message without a method is refused when it has an id, else ignored", async () => {
		const answers = await serve([JSON.stringify({ jsonrpc: "2.0", id: 3 }), JSON.stringify([1, 2]), JSON.stringify({ jsonrpc: "2.0", id: 4, result: {} })], async () => null);
		expect(answers).toEqual([
			{ jsonrpc: "2.0", id: 3, error: { code: INVALID_REQUEST, message: "invalid request" } },
			{ jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "invalid request" } },
		]);
	});

	test("answers each request when it finishes, and returns once every one is answered", async () => {
		const slow = Promise.withResolvers<void>();
		const handle: Handler = async method => {
			if (method === "slow") await slow.promise;
			return method;
		};
		const written: string[] = [];
		await serveJsonRpc(linesOf([request(1, "slow"), request(2, "fast")]), line => {
			written.push(line);
			if (written.length === 1) slow.resolve();
		}, handle);
		expect(written.map(line => JSON.parse(line))).toMatchObject([{ id: 2 }, { id: 1 }]);
	});
});
