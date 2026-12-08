/** The built bundle: `bun build --target node` of `extension/mcp/index.ts`, run under node, speaks MCP on stdio. */
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { SERVER_NAME } from "../../extension/mcp/server.ts";
import { useTempDirs } from "../fakes.ts";

const ENTRY = resolve(import.meta.dir, "../../extension/mcp/index.ts");

/** Builds the bundle into `dir` like `bun run build:mcp` does. */
async function build(dir: string): Promise<string> {
	const outfile = join(dir, "agent-message-bus-mcp.js");
	const proc = Bun.spawn([process.execPath, "build", ENTRY, "--target", "node", "--outfile", outfile], { stdout: "pipe", stderr: "pipe" });
	expect(await proc.exited).toBe(0);
	return outfile;
}

describe("the node bundle", () => {
	const tempDir = useTempDirs();

	test(
		"answers initialize and tools/list under node and exits 0 when stdin closes",
		async () => {
			const dir = await tempDir();
			const bundle = await build(dir);
			const config = join(dir, "bus.json");
			// Nothing listens on port 9: the start retries in the background while the tools are listed.
			await writeFile(config, JSON.stringify({ url: "http://127.0.0.1:9", space: "demo", name: "worker-1", token: "t" }));
			const node = Bun.which("node");
			if (!node) throw new Error("node is not on PATH");
			const child = spawn(node, [bundle, "--config", config], { stdio: ["pipe", "pipe", "pipe"] });
			const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
			const next = async (): Promise<unknown> => {
				const line = await answers.next();
				if (line.done) throw new Error("the server closed stdout");
				return JSON.parse(line.value);
			};
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })}\n`);
			expect(await next()).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: SERVER_NAME } } });
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
			expect(await next()).toMatchObject({ id: 2, result: { tools: expect.arrayContaining([expect.objectContaining({ name: "bus_send_direct" })]) } });
			const exited = new Promise<number | null>(done => child.on("exit", done));
			child.stdin.end();
			expect(await exited).toBe(0);
		},
		30_000,
	);
});
