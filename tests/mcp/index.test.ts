/** The built bundle: `bun build --target node` of `extension/mcp/index.ts`, run under node, speaks MCP on stdio. */
import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SERVER_NAME } from "../../extension/mcp/server.ts";
import { useTempDirs } from "../fakes.ts";

const ENTRY = resolve(import.meta.dir, "../../extension/mcp/index.ts");

/** Builds the bundle into `dir` like `bun run build:mcp` does. */
async function build(dir: string): Promise<string> {
	const outfile = join(dir, "agent-message-bus-mcp.js");
	const proc = Bun.spawn([process.execPath, "build", ENTRY, "--target", "node", "--outfile", outfile], { stdout: "pipe", stderr: "pipe" });
	const [code, output] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
	if (code !== 0) throw new Error(`bun build exited with ${code}: ${output}`);
	return outfile;
}

/** How long one step of the session may take before the test kills node and reports its stderr. */
const STEP_MS = 10_000;

/** The bundle running under node: send a message, read the next answer line, end stdin and get the exit code. */
function runUnderNode(node: string, bundle: string, config: string) {
	const proc = Bun.spawn([node, bundle, "--config", config], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
	const stderr = new Response(proc.stderr).text();
	const reader = proc.stdout.pipeThrough(new TextDecoderStream()).getReader();
	let buffered = "";
	const failure = async (why: string) => new Error(`${why}; node ${node} exited with ${await proc.exited}, stderr: ${await stderr}`);
	/** `step`, or a failure naming it once STEP_MS passed (a real process: its own clock, no fake timers). */
	async function within<T>(why: string, step: Promise<T>): Promise<T> {
		const { promise, resolve } = Promise.withResolvers<"late">();
		const timer = setTimeout(() => resolve("late"), STEP_MS);
		const result = await Promise.race([step, promise]).finally(() => clearTimeout(timer));
		if (result !== "late") return result;
		proc.kill();
		throw await failure(`${why} took over ${STEP_MS} ms`);
	}
	async function readLine(): Promise<string> {
		for (let newline = buffered.indexOf("\n"); newline === -1; newline = buffered.indexOf("\n")) {
			const chunk = await reader.read();
			if (chunk.done) throw await failure("stdout closed before an answer");
			buffered += chunk.value;
		}
		const line = buffered.slice(0, buffered.indexOf("\n"));
		buffered = buffered.slice(line.length + 1);
		return line;
	}
	return {
		send(message: object): void {
			proc.stdin.write(`${JSON.stringify(message)}\n`);
			proc.stdin.flush();
		},
		next: async (): Promise<unknown> => JSON.parse(await within("an answer", readLine())),
		close(): Promise<number> {
			proc.stdin.end();
			return within("the exit after stdin closed", proc.exited);
		},
	};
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
			const server = runUnderNode(node, bundle, config);
			server.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
			expect(await server.next()).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: SERVER_NAME } } });
			server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
			server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
			expect(await server.next()).toMatchObject({ id: 2, result: { tools: expect.arrayContaining([expect.objectContaining({ name: "bus_send_direct" })]) } });
			expect(await server.close()).toBe(0);
		},
		30_000,
	);
});
