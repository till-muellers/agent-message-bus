/** The whole MCP server on fakes: its config, the MCP session, the bus calls and the delivery of incoming entries. */
import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunOptions } from "../../extension/pi/lib/process/runner.ts";
import { runServer, type ServerDeps } from "../../extension/mcp/server.ts";
import { callsTo, entry, fakeBus, type FakeBusOptions, liveStream, noSleep, until, useTempDirs } from "../fakes.ts";

/** Lines the test pushes one by one, as a client writes them to the server's stdin. */
function clientLines() {
	const queue: string[] = [];
	let wake: (() => void) | undefined;
	let closed = false;
	async function* lines(): AsyncGenerator<string> {
		for (;;) {
			const next = queue.shift();
			if (next !== undefined) yield next;
			else if (closed) return;
			else await new Promise<void>(resolve => (wake = resolve));
		}
	}
	const poke = () => {
		wake?.();
		wake = undefined;
	};
	return {
		lines: lines(),
		send: (message: object) => {
			queue.push(JSON.stringify(message));
			poke();
		},
		close: () => {
			closed = true;
			poke();
		},
	};
}

interface Answer {
	id: number;
	result?: unknown;
	error?: unknown;
}

const MEMBER = { kind: "member", name: "worker-1", spaces: [{ name: "demo", role: "member" }] };
const whoami = () => Response.json({ result: MEMBER });

describe("runServer", () => {
	const tempDir = useTempDirs();

	async function configFile(config: object): Promise<string> {
		const path = join(await tempDir(), "bus.json");
		await writeFile(path, JSON.stringify(config));
		return path;
	}

	async function start(config: object, bus: FakeBusOptions, env: Record<string, string> = {}) {
		const fake = fakeBus(bus);
		const client = clientLines();
		const written: Answer[] = [];
		const logs: string[] = [];
		const ran: { command: string; args: string[]; options?: RunOptions }[] = [];
		const deps: ServerDeps = {
			argv: ["--config", await configFile(config)],
			env,
			lines: client.lines,
			write: line => void written.push(JSON.parse(line) as Answer),
			log: message => void logs.push(message),
			fetchFn: fake.fetchFn,
			run: async (command, args, options) => {
				ran.push({ command, args, options });
				return { code: 0, stdout: "", stderr: "" };
			},
			sleep: noSleep,
		};
		const exit = runServer(deps);
		const answer = async (id: number): Promise<Answer> => {
			await until(() => written.some(message => message.id === id));
			const found = written.find(message => message.id === id);
			if (!found) throw new Error(`no answer ${id}`);
			return found;
		};
		return { fake, client, logs, ran, exit, answer };
	}

	const CONFIG = { url: "http://bus.test", space: "demo", name: "worker-1", token: "t" };

	test("without --config it logs the usage and exits 2", async () => {
		const logs: string[] = [];
		const deps = { argv: [], env: {}, lines: clientLines().lines, write: () => {}, log: (m: string) => void logs.push(m), fetchFn: fakeBus().fetchFn, run: async () => ({ code: 0, stdout: "", stderr: "" }) };
		expect(await runServer(deps)).toBe(2);
		expect(logs).toEqual(["usage: agent-message-bus-mcp --config <path to JSON config>"]);
	});

	test("an invalid config logs each problem and exits 2", async () => {
		const { exit, logs } = await start({ url: "http://bus.test" }, {});
		expect(await exit).toBe(2);
		expect(logs).toEqual(["config: space: a non-empty string is required", "config: name: a non-empty string is required", "config: token: a non-empty string is required"]);
	});

	test("answers initialize and tools/list, runs a tool in the configured space, and exits 0 when stdin ends", async () => {
		const { fake, client, logs, exit, answer } = await start(CONFIG, { tools: { bus_whoami: whoami } });
		client.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agy", version: "1" } } });
		client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
		client.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
		expect(await answer(1)).toMatchObject({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "agent-message-bus" } } });
		expect(await answer(2)).toMatchObject({ result: { tools: [{ name: "bus_send_direct" }, { name: "bus_inbox_read" }, { name: "bus_inbox_ack" }, { name: "bus_list_participants" }] } });
		await until(() => logs.some(log => log.startsWith("connected to ")));
		client.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bus_send_direct", arguments: { to: "lead", body: "hi" } } });
		expect(await answer(3)).toMatchObject({ result: { content: [{ type: "text" }] } });
		expect(callsTo(fake, "/bus_send_direct").map(call => call.body)).toEqual([{ to: "lead", body: "hi", space: "demo" }]);
		client.close();
		expect(await exit).toBe(0);
	});

	test("a tool called before the bus confirmed the identity is an error result", async () => {
		const { client, exit, answer } = await start(CONFIG, { tools: { bus_whoami: () => Response.json({ result: { ...MEMBER, name: "other" } }) } });
		client.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bus_list_participants", arguments: {} } });
		expect(await answer(1)).toMatchObject({ result: { isError: true, content: [{ text: expect.stringMatching(/^unavailable: /) }] } });
		client.close();
		await exit;
	});

	test("with a delivery, an incoming entry runs the command with its subject and body, then is acked", async () => {
		const live = liveStream();
		const delivery = { command: "orca", args: ["send", "--to", "orca_session_id:${ORCA_AGENT_SESSION_ID}", "--subject", "{subject}", "--body-file", "-"], stdin: "body" };
		const { fake, client, ran, exit, answer } = await start({ ...CONFIG, delivery }, { tools: { bus_whoami: whoami }, streams: [live.response] }, { ORCA_AGENT_SESSION_ID: "sess-9" });
		client.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		expect(JSON.stringify(await answer(1))).not.toContain("bus_inbox_ack");
		await live.opened;
		live.push(entry(5, { from: "lead", body: "Please call me." }));
		await until(() => callsTo(fake, "/bus_inbox_ack").length > 0);
		expect(ran).toHaveLength(1);
		expect(ran[0].args).toEqual(["send", "--to", "orca_session_id:sess-9", "--subject", "Bus: message from lead", "--body-file", "-"]);
		expect(ran[0].options?.input).toContain("Please call me.");
		expect(callsTo(fake, "/bus_inbox_ack").map(call => call.body)).toEqual([{ upTo: 5 }]);
		client.close();
		expect(await exit).toBe(0);
	});
});
