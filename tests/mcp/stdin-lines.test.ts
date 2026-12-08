/** The server's line source: no line of stdin is lost, whenever the server starts reading. */
import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { inputLines } from "../../extension/mcp/stdin-lines.ts";

describe("inputLines", () => {
	test("keeps the lines that arrive before anyone reads them, as a client's initialize does while the config is read", async () => {
		const input = new PassThrough();
		const lines = inputLines(input);
		input.end('{"id":1}\r\n{"id":2}\n');
		// The server reads its config first: the stream flows for a while before the first line is taken.
		const { promise, resolve } = Promise.withResolvers<void>();
		setImmediate(resolve);
		await promise;
		const read: string[] = [];
		for await (const line of lines) read.push(line);
		expect(read).toEqual(['{"id":1}', '{"id":2}']);
	});
});
