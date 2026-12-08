/** The built bundle: `bun build --target node` of `extension/mcp/index.ts`, run under node, speaks MCP on stdio. */
import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SERVER_NAME } from "../../extension/mcp/server.ts";
import { useTempDirs } from "../fakes.ts";

const ENTRY = resolve(import.meta.dir, "../../extension/mcp/index.ts");

/** How long the session may take before the test kills node and reports what it wrote. */
const SESSION_MS = 10_000;

/** Builds the bundle into `dir` like `bun run build:mcp` does. */
async function build(dir: string): Promise<string> {
	const outfile = join(dir, "agent-message-bus-mcp.js");
	const proc = Bun.spawn([process.execPath, "build", ENTRY, "--target", "node", "--outfile", outfile], { stdout: "pipe", stderr: "pipe" });
	const [code, output] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
	if (code !== 0) throw new Error(`bun build exited with ${code}: ${output}`);
	return outfile;
}

interface Session {
	code: number;
	answers: unknown[];
	stderr: string;
}

/**
 * Runs the bundle under node with every message already waiting on its stdin, which then ends, as a client does that
 * writes before the server has read its config. Killed after SESSION_MS (a real process: its own clock, no fake timers).
 */
async function session(node: string, bundle: string, config: string, messages: readonly object[]): Promise<Session> {
	const input = new Blob(messages.map(message => `${JSON.stringify(message)}\n`));
	const proc = Bun.spawn([node, bundle, "--config", config], { stdin: input, stdout: "pipe", stderr: "pipe" });
	const timer = setTimeout(() => proc.kill(), SESSION_MS);
	const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
	clearTimeout(timer);
	const answers = stdout.split("\n").flatMap(line => (line ? [JSON.parse(line)] : []));
	return { code, answers, stderr };
}

describe("the node bundle", () => {
	const tempDir = useTempDirs();

	test(
		"answers messages that wait on stdin before it read its config, and exits 0 when stdin ends",
		async () => {
			const dir = await tempDir();
			const bundle = await build(dir);
			const config = join(dir, "bus.json");
			// Nothing listens on port 9: the start retries in the background while the tools are listed.
			await writeFile(config, JSON.stringify({ url: "http://127.0.0.1:9", space: "demo", name: "worker-1", token: "t" }));
			const node = Bun.which("node");
			if (!node) throw new Error("node is not on PATH");
			const result = await session(node, bundle, config, [
				{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
				{ jsonrpc: "2.0", method: "notifications/initialized" },
				{ jsonrpc: "2.0", id: 2, method: "tools/list" },
			]);
			expect(result).toMatchObject({
				code: 0,
				answers: [
					{ id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: SERVER_NAME } } },
					{ id: 2, result: { tools: expect.arrayContaining([expect.objectContaining({ name: "bus_send_direct" })]) } },
				],
			});
		},
		30_000,
	);
});
