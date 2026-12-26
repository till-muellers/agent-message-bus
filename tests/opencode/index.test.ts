/** The opencode plugin wired into a fake opencode against the fake bus. */
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RemoteTool } from "../../extension/client/bus/client.ts";
import type { Entry } from "../../extension/client/bus/entry.ts";
import type { JsonSchema } from "../../extension/client/bus/json-schema.ts";
import { LEDGER_TOOLS } from "../../extension/client/session/ledger.ts";
import { type BusPluginOptions, createBusPlugin } from "../../extension/opencode/index.ts";
import { callsTo, entry, errorResponse, fakeBus, type FakeBusOptions, liveStream, URL_, until, useTempDirs } from "../fakes.ts";
import { type FakeOpencode, type FakeOptions, type ModelReply, startOpencode } from "./fake-opencode.ts";

const TOKEN = "amb_m_secret_token";
const OPTIONS = { serverUrl: URL_, space: "demo", name: "worker-1", token: TOKEN };
const SCHEMA: JsonSchema = { type: "object", properties: { space: { type: "string" }, to: { type: "string" }, body: { type: "string" } }, required: ["space"] };
const WAIT: JsonSchema = { type: "object", properties: { after: { type: "integer" }, from: { type: "string" }, timeoutSeconds: { type: "integer" } } };
const LIST: RemoteTool[] = LEDGER_TOOLS.map(name => ({ name, description: `about ${name}`, inputSchema: name === "bus_wait" ? WAIT : SCHEMA }));
const MEMBER = { kind: "member", name: "worker-1", space: "demo", spaces: [{ name: "demo", role: "member" }] };
const SETTINGS = { exposure: "direct", staleTopicMessages: "deliver", replyHints: true };

const tempDir = useTempDirs();
let configDir: string;
beforeEach(async () => void (configDir = await tempDir()));
const logFile = () => join(configDir, "logs", "till-muellers.agent-message-bus.log");

/** A bus that knows worker-1 in demo and serves the given streams, one after another. */
function bus(streams = [liveStream()], options: FakeBusOptions = {}) {
	const fake = fakeBus({
		list: LIST,
		streams: streams.map(stream => stream.response),
		...options,
		tools: {
			bus_whoami: () => Response.json({ result: MEMBER }),
			bus_list_participants: () => Response.json({ result: ["lead", "worker-1", "worker-2"].map(name => ({ name })) }),
			...options.tools,
		},
	});
	return { ...fake, streams };
}

/** Waits between two tries until the plugin stops, so a test sees one try only. */
const oneTry: BusPluginOptions["sleep"] = (_ms, signal) => new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));

interface Setup extends BusPluginOptions {
	options?: Record<string, unknown>;
	model?: FakeOptions["model"];
}

const started = (b: ReturnType<typeof bus>, { options = OPTIONS, model, env, ...rest }: Setup = {}): Promise<FakeOpencode> =>
	startOpencode({ options, model, plugin: () => createBusPlugin({ fetchFn: b.fetchFn, sleep: oneTry, env: { OPENCODE_CONFIG_DIR: configDir, ...env }, ...rest }) });

/** Prompted once and connected, the first run over. */
async function connected(setup: Setup = {}, b = bus()) {
	const opencode = await started(b, setup);
	await opencode.prompt("ses_root", "hello");
	await b.streams[0]!.opened;
	await opencode.idle();
	await until(() => connections(opencode).length > 0);
	return { opencode, b, stream: b.streams[0]! };
}

/** A model that keeps its run busy from the call on that `when` names, until `answer`. */
function heldModel(when: (text: string) => boolean) {
	const held = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<ModelReply>();
	const model: FakeOptions["model"] = ({ texts }) => {
		if (!when(texts.at(-1)!)) return;
		held.resolve();
		return answered.promise;
	};
	return { model, held: held.promise, answer: (reply?: ModelReply) => answered.resolve(reply) };
}

const events = (opencode: FakeOpencode, name: string) => opencode.published.filter(event => event.type === `rpc.agent-message-bus.${name}`).map(event => event.data);
const connections = (opencode: FakeOpencode) => events(opencode, "connection");
const acks = (b: { calls: Parameters<typeof callsTo>[0]["calls"] }) => callsTo(b, "/v1/tools/bus_inbox_ack").map(call => call.body);
const direct = (id: number, extra: Partial<Entry> = {}) => entry(id, { from: "worker-2", body: `body ${id}`, ...extra });
/** The entries opencode took, by the end of their message ids. */
const entryIds = (opencode: FakeOpencode) => opencode.admitted.map(message => Number(message.id.split("_").at(-1)));
const closedTopic = (id: number) => entry(id, { type: "topic_closed", topic: "dev", class: "deferred" });
const isRead = (opencode: FakeOpencode, text: string) => opencode.requests.some(request => request.texts.some(part => part.includes(text)));
const reports = (opencode: FakeOpencode) => opencode.admitted.filter(message => message.text.includes("reports a problem")).map(message => message.description);

describe("options", () => {
	test("problems are reported once each, to the log and to the session with its first prompt, never with the token", async () => {
		const b = bus();
		const opencode = await started(b, { options: { ...OPTIONS, spcae: "demo", exposure: "everywhere" } });
		const log = readFileSync(logFile(), "utf8");
		expect(log).toContain("agent-message-bus.spcae: unknown key");
		expect(log).not.toContain(TOKEN);
		expect(opencode.admitted).toEqual([]);

		await opencode.reload();
		await opencode.prompt("ses_root", "hello");
		await opencode.prompt("ses_root", "again");
		expect(reports(opencode).toSorted()).toEqual([
			"till-muellers.agent-message-bus: agent-message-bus.exposure: must be equal to one of the allowed values",
			"till-muellers.agent-message-bus: agent-message-bus.spcae: unknown key",
		]);
		expect(opencode.admitted.every(message => message.resume === false)).toBe(true);
		expect(JSON.stringify(opencode.admitted)).not.toContain(TOKEN);
		expect(b.calls).toEqual([]);
		expect(await opencode.rpc("status", {})).toEqual({ active: false, tools: [] });
	});

	test("an unset variable is reported by its name", async () => {
		const opencode = await started(bus(), { options: { ...OPTIONS, token: "${WORKER_TOKEN}" } });
		await opencode.prompt("ses_root", "hello");
		expect(reports(opencode)).toEqual(["till-muellers.agent-message-bus: agent-message-bus.token: environment variable WORKER_TOKEN is not set"]);
	});

	test("without options and variables the plugin stays silent", async () => {
		const b = bus();
		const opencode = await started(b, { options: {} });
		await opencode.prompt("ses_root", "hello");
		await opencode.idle();
		expect(b.calls).toEqual([]);
		expect(opencode.admitted).toEqual([]);
		expect(existsSync(logFile())).toBe(false);
	});

	test("the fallback variables are taken out of the environment and still there after a reload", async () => {
		const env = { AGENT_BUS_URL: URL_, AGENT_BUS_TOKEN: "amb_m_env", OPENCODE_CONFIG_DIR: configDir };
		const b = bus([liveStream(), liveStream()]);
		const opencode = await startOpencode({ options: { space: "demo", name: "worker-1" }, plugin: () => createBusPlugin({ fetchFn: b.fetchFn, sleep: oneTry, env }) });
		expect(env).toEqual({ OPENCODE_CONFIG_DIR: configDir } as typeof env);
		await opencode.prompt("ses_root", "hello");
		await b.streams[0]!.opened;
		await opencode.reload();
		await b.streams[1]!.opened;
		expect(callsTo(b, "/v1/inbox/stream").map(call => call.auth)).toEqual(["Bearer amb_m_env", "Bearer amb_m_env"]);
	});
});

describe("the agent's own session", () => {
	test("the bus stream opens at the first prompt of a root session, not at setup and not for a subagent", async () => {
		const b = bus();
		const opencode = await started(b);
		await opencode.prompt("ses_child", "from a subagent call");
		await opencode.idle("ses_child");
		expect(b.calls).toEqual([]);
		await opencode.prompt("ses_root", "hello");
		await b.streams[0]!.opened;
		expect(callsTo(b, "/v1/inbox/stream")).toHaveLength(1);
	});

	test("an entry goes to the root session of the latest prompt", async () => {
		const { opencode, b, stream } = await connected();
		await opencode.prompt("ses_other", "hello");
		await opencode.prompt("ses_child", "from a subagent call");
		stream.push(direct(1));
		await until(() => acks(b).length === 1);
		expect(opencode.admitted.map(message => message.sessionID)).toEqual(["ses_other"]);
		expect(callsTo(b, "/v1/inbox/stream")).toHaveLength(1);
	});
});

describe("delivery", () => {
	test("an entry wakes the idle session and is acknowledged once a model request carried it", async () => {
		const { opencode, b, stream } = await connected();
		stream.push(direct(1));
		await until(() => acks(b).length === 1);
		expect(acks(b)).toEqual([{ upTo: 1 }]);
		expect(opencode.requests.at(-1)!.texts.at(-1)).toContain("demo · direct · from worker-2\nbody 1");
		expect(opencode.admitted[0]).toMatchObject({ description: "Message bus: direct message from worker-2", resume: true });
	});

	test("an entry that comes during a run reaches the next model call of that run and is not acknowledged before", async () => {
		const { model, held, answer } = heldModel(text => text === "work");
		const { opencode, b, stream } = await connected({ model });
		await opencode.prompt("ses_root", "work");
		await held;
		stream.push(direct(1));
		await until(() => events(opencode, "entry").length === 1);
		expect(acks(b)).toEqual([]);
		expect(isRead(opencode, "body 1")).toBe(false);

		answer();
		await opencode.idle();
		expect(isRead(opencode, "body 1")).toBe(true);
		await until(() => acks(b).length === 1);
		expect(opencode.published.filter(event => event.type === "session.execution.started")).toHaveLength(2);
	});

	test("a deferred entry starts no run and comes with the next one", async () => {
		const { opencode, b, stream } = await connected();
		stream.push(entry(1, { type: "topic_closed", topic: "dev", class: "deferred" }));
		await until(() => events(opencode, "entry").length === 1);
		expect(opencode.requests).toHaveLength(1);
		expect(acks(b)).toEqual([]);

		await opencode.prompt("ses_root", "next");
		await opencode.idle();
		await until(() => acks(b).length === 1);
		expect(opencode.requests.at(-1)!.texts.at(-1)).toBe("next");
		expect(opencode.requests.at(-1)!.texts.at(-2)).toContain("dev");
		expect(events(opencode, "entry")).toMatchObject([{ deliverAs: "nextTurn" }]);
	});

	test("an entry a summary request carried is acknowledged, because no later request carries it", async () => {
		const { opencode, b, stream } = await connected();
		stream.push(entry(1, { type: "topic_closed", topic: "dev", class: "deferred" }));
		await until(() => opencode.admitted.length === 1);
		await opencode.compact();
		await until(() => acks(b).length === 1);
		expect(acks(b)).toEqual([{ upTo: 1 }]);
	});

	test("an entry replayed after a restart has the same id, so opencode takes it once and the model reads it once", async () => {
		const b = bus([liveStream(), liveStream()]);
		const { opencode } = await connected({}, b);
		b.streams[0]!.push(entry(1, { type: "topic_closed", topic: "dev", class: "deferred" }));
		await until(() => opencode.admitted.length === 1);

		await opencode.restart();
		await opencode.prompt("ses_root", "back");
		await b.streams[1]!.opened;
		b.streams[1]!.push(entry(1, { type: "topic_closed", topic: "dev", class: "deferred" }));
		b.streams[1]!.push(direct(2));
		await until(() => isRead(opencode, "body 2"));
		await opencode.idle();
		expect(entryIds(opencode)).toEqual([1, 2]);
		expect(events(opencode, "entry").map(({ entry }) => (entry as Entry).id)).toEqual([1, 2]);
		expect(opencode.requests.at(-1)!.texts.filter(text => text.includes("dev"))).toHaveLength(1);
	});

	test("an entry the model read from opencode's inbox before the bus replayed it is acknowledged with the replay", async () => {
		const b = bus([liveStream(), liveStream()]);
		const { opencode } = await connected({}, b);
		const deferred = entry(1, { type: "topic_closed", topic: "dev", class: "deferred" });
		b.streams[0]!.push(deferred);
		await until(() => opencode.admitted.length === 1);

		await opencode.restart();
		await opencode.prompt("ses_root", "back");
		await opencode.idle();
		expect(isRead(opencode, "dev")).toBe(true);
		expect(acks(b)).toEqual([]);
		await b.streams[1]!.opened;
		b.streams[1]!.push(deferred);
		await until(() => acks(b).length === 1);
		expect(opencode.requests).toHaveLength(2);
	});

	test("an entry the model read is acknowledged after a restart, even if its ack failed and a compaction took it away", async () => {
		let failures = 1;
		const ack = () => (failures-- > 0 ? errorResponse(503, "unavailable", "stopping") : Response.json({ result: { acked: 1 } }));
		const b = bus([liveStream(), liveStream()], { tools: { bus_inbox_ack: ack } });
		const { opencode } = await connected({}, b);
		b.streams[0]!.push(direct(1));
		await until(() => acks(b).length === 1);
		await opencode.idle();
		await opencode.compact();

		await opencode.restart();
		await opencode.prompt("ses_root", "back");
		await b.streams[1]!.opened;
		b.streams[1]!.push(direct(1));
		b.streams[1]!.push(direct(2));
		await until(() => acks(b).length > 1 && JSON.stringify(acks(b).at(-1)) === '{"upTo":2}');
		expect(entryIds(opencode)).toEqual([1, 2]);
	});

	describe("what the model has not read goes along to the next prompt", () => {
		test("from a cancelled chat into a new one, where it is read once and acknowledged", async () => {
			const { model, held } = heldModel(text => text === "work");
			const { opencode, b, stream } = await connected({ model });
			await opencode.prompt("ses_root", "work");
			await held;
			stream.push(direct(1));
			await until(() => events(opencode, "entry").length === 1);
			opencode.cancel();

			await opencode.prompt("ses_other", "a new chat");
			await opencode.idle("ses_other");
			stream.push(direct(2));
			await until(() => isRead(opencode, "body 2"));
			await until(() => JSON.stringify(acks(b).at(-1)) === '{"upTo":2}');
			const { sessionID, texts } = opencode.requests.at(-1)!;
			expect(sessionID).toBe("ses_other");
			expect(texts.filter(text => text.includes("body 1"))).toHaveLength(1);
			expect(events(opencode, "entry")).toHaveLength(2);
		});

		test("when it waited in the earlier chat for a run", async () => {
			const { opencode, b, stream } = await connected();
			stream.push(closedTopic(1));
			await until(() => events(opencode, "entry").length === 1);
			await opencode.prompt("ses_other", "a new chat");
			await opencode.idle("ses_other");
			await until(() => acks(b).length === 1);
			expect(opencode.requests.at(-1)!.texts).toEqual([expect.stringContaining("dev"), "a new chat"]);
		});

		test("when opencode refused it, which is logged and no matter for the agent", async () => {
			const { opencode, b, stream } = await connected();
			opencode.refuseNext();
			stream.push(direct(1));
			await until(() => existsSync(logFile()));
			expect(readFileSync(logFile(), "utf8")).toContain("entry 1: opencode refused it");
			await opencode.prompt("ses_root", "next");
			await opencode.idle();
			await until(() => acks(b).length === 1);
			expect(isRead(opencode, "body 1")).toBe(true);
			expect(events(opencode, "entry")).toHaveLength(1);
			expect(reports(opencode)).toEqual([]);
		});
	});

	test("the id differs between sessions, because opencode refuses one that another session used", async () => {
		const b = bus([liveStream(), liveStream()]);
		const { opencode } = await connected({}, b);
		b.streams[0]!.push(direct(1));
		await until(() => opencode.admitted.length === 1);
		await opencode.restart();
		await opencode.prompt("ses_other", "a new chat");
		await b.streams[1]!.opened;
		b.streams[1]!.push(direct(1));
		await until(() => opencode.admitted.length === 2);
		expect(new Set(opencode.admitted.map(message => message.id)).size).toBe(2);
		expect(reports(opencode)).toEqual([]);
	});

	test("ack-unseen drops a topic message from before the first stream and delivers a direct one", async () => {
		const now = () => Date.parse("2026-11-08T10:00:10Z");
		const { opencode, b, stream } = await connected({ options: { ...OPTIONS, staleTopicMessages: "ack-unseen" }, now });
		stream.push(entry(1, { type: "topic_message", topic: "dev", createdAt: "2026-11-08T10:00:00Z" }));
		stream.push(direct(2, { createdAt: "2026-11-08T10:00:01Z" }));
		await until(() => acks(b).length === 2);
		expect(entryIds(opencode)).toEqual([2]);
	});
});

describe("the context block", () => {
	test("it is in every request of the own session once connected, and never in a subagent's", async () => {
		const { opencode } = await connected();
		await opencode.prompt("ses_root", "next");
		await opencode.idle();
		expect(opencode.requests.at(-1)!.system.at(-1)).toContain("You are member `worker-1`");
		expect(opencode.requests.at(-1)!.system.at(-1)).toContain("GUIDE");
		await opencode.prompt("ses_child", "task");
		await opencode.idle("ses_child");
		expect(opencode.requests.at(-1)!.system).toEqual(["base prompt"]);
	});
});

describe("tools", () => {
	test("they are declared outside code mode under one permission, before an entry can start a run", async () => {
		const { opencode, stream } = await connected();
		expect([...opencode.tools().keys()]).toEqual(LEDGER_TOOLS);
		expect(opencode.tools().get("bus_send_direct")).toMatchObject({ description: "about bus_send_direct", options: { codemode: false, permission: "agent-message-bus" } });
		stream.push(direct(1));
		await until(() => isRead(opencode, "body 1"));
		expect(opencode.requests.at(-1)!.tools).toEqual(LEDGER_TOOLS);
	});

	test("a call acts in the configured space; an error is what the model reads", async () => {
		const { opencode, b } = await connected();
		await opencode.callTool("bus_list_topics", {});
		expect(callsTo(b, "/v1/tools/bus_list_topics").map(call => call.body)).toEqual([{ space: "demo" }]);
		await expect(opencode.callTool("bus_send_direct", { space: "other" })).rejects.toThrow("invalid: space is fixed");
	});

	test("deferred exposure declares none and still runs them over the RPC", async () => {
		const { opencode } = await connected({ options: { ...OPTIONS, exposure: "deferred" } });
		expect(opencode.tools().size).toBe(0);
		expect(await opencode.rpc("call", { tool: "bus_list_topics" })).toEqual({ result: { acked: 1 } });
		expect(connections(opencode)).toEqual([{ state: "connected", agent: "worker-1", space: "demo", tools: LEDGER_TOOLS }]);
	});

	test("an entry that ends a bus_wait is in the session before the tool returns", async () => {
		const { model, held, answer } = heldModel(text => text === "work");
		const { opencode, stream } = await connected({ model });
		await opencode.prompt("ses_root", "work");
		await held;
		answer({ calls: [{ tool: "bus_wait", input: { timeoutSeconds: 60, from: "lead" } }] });
		// The tool call is on its way within this turn of the event loop.
		await new Promise(resolve => setImmediate(resolve));
		stream.push(direct(1));
		await opencode.idle();
		const last = opencode.requests.at(-1)!.texts;
		expect(last.at(-2)).toBe("[]");
		expect(last.at(-1)).toContain("body 1");
	});
});

describe("connection", () => {
	test("another session on the inbox is reported and the tools keep working", async () => {
		const b = bus([], { streams: [() => errorResponse(409, "conflict", "already connected")] });
		const opencode = await started(b);
		await opencode.prompt("ses_root", "hello");
		await until(() => reports(opencode).length === 1);
		expect(reports(opencode)).toEqual(["till-muellers.agent-message-bus: another session is already connected as worker-1; inbox not delivered here"]);
		expect(connections(opencode)).toEqual([{ state: "conflict", agent: "worker-1", space: "demo", tools: LEDGER_TOOLS }]);
		await opencode.callTool("bus_list_topics", {});
		expect(callsTo(b, "/v1/tools/bus_list_topics")).toHaveLength(1);
	});

	test("while the stream is away the tools stay offered", async () => {
		const { opencode, stream } = await connected();
		stream.close();
		await until(() => connections(opencode).length === 2);
		expect(connections(opencode)[1]).toEqual({ state: "retrying", agent: "worker-1", space: "demo", tools: LEDGER_TOOLS });
		expect(opencode.tools().size).toBe(LEDGER_TOOLS.length);
	});

	test("a lost connection is logged and no matter for the agent", async () => {
		const stream = liveStream();
		const refused = () => {
			throw new Error("fetch failed");
		};
		const b = bus([stream], { streams: [stream.response, refused, liveStream().response] });
		const { opencode } = await connected({ sleep: async () => {} }, b);
		stream.close();
		await until(() => connections(opencode).filter(({ state }) => state === "connected").length === 2);
		expect(readFileSync(logFile(), "utf8")).toContain("fetch failed");
		expect(reports(opencode)).toEqual([]);
	});

	test("a rejected token withdraws the tools, and the event says there are none", async () => {
		const opencode = await started(bus([]));
		await opencode.prompt("ses_root", "hello");
		await until(() => connections(opencode).length === 1);
		expect(connections(opencode)).toEqual([{ state: "logged-out", agent: "worker-1", space: "demo", tools: [] }]);
		expect(opencode.tools().size).toBe(0);
		expect(reports(opencode)).toEqual(["till-muellers.agent-message-bus: token rejected; bus tools deactivated"]);
		expect(await opencode.rpc("status", {})).toEqual({ active: false, state: "logged-out", agent: "worker-1", space: "demo", tools: [], settings: SETTINGS });
	});

	test("a reload keeps the session and the line ack-unseen draws, and delivers what was not acknowledged once", async () => {
		const b = bus([liveStream(), liveStream()]);
		let now = Date.parse("2026-11-08T10:00:10Z");
		const { opencode } = await connected({ options: { ...OPTIONS, staleTopicMessages: "ack-unseen" }, now: () => now }, b);
		const deferred = entry(1, { type: "topic_closed", topic: "dev", class: "deferred", createdAt: "2026-11-08T10:00:20Z" });
		b.streams[0]!.push(deferred);
		await until(() => opencode.admitted.length === 1);

		now = Date.parse("2026-11-08T11:00:00Z");
		await opencode.reload();
		await b.streams[1]!.opened;
		b.streams[1]!.push(deferred);
		b.streams[1]!.push(entry(2, { type: "topic_message", topic: "dev", createdAt: "2026-11-08T10:30:00Z" }));
		await until(() => acks(b).length === 1);
		expect(acks(b)).toEqual([{ upTo: 2 }]);
		expect(entryIds(opencode)).toEqual([1, 2]);
		expect(opencode.admitted.map(message => message.sessionID)).toEqual(["ses_root", "ses_root"]);
		expect(reports(opencode)).toEqual([]);
	});
});

describe("the RPC", () => {
	test("status names the settings before any session, then the connection, never the token", async () => {
		const b = bus();
		const opencode = await started(b);
		expect(await opencode.rpc("status", {})).toEqual({ active: false, agent: "worker-1", space: "demo", tools: [], settings: SETTINGS });
		await expect(opencode.rpc("call", { tool: "bus_list_topics" })).rejects.toEqual({ type: "bus", message: "the bus plugin is not active", data: { code: "unavailable" } });
		expect(await opencode.rpc("run", { tool: "bus_wait" })).toEqual({ isError: true, text: "unavailable: the bus plugin is not active" });

		await opencode.prompt("ses_root", "hello");
		await until(() => connections(opencode).length === 1);
		const status = await opencode.rpc("status", {});
		expect(status).toEqual({ active: true, state: "connected", agent: "worker-1", space: "demo", tools: LEDGER_TOOLS, settings: SETTINGS });
		expect(JSON.stringify([status, opencode.published])).not.toContain(TOKEN);
	});

	test("call answers with the server's data and its error code", async () => {
		const b = bus([liveStream()], { tools: { bus_send_direct: () => errorResponse(404, "not_found", "no such participant") } });
		const { opencode } = await connected({}, b);
		await expect(opencode.rpc("call", { tool: "bus_send_direct", args: { to: "x", body: "y" } })).rejects.toEqual({ type: "bus", message: "no such participant", data: { code: "not_found" } });
		await expect(opencode.rpc("call", { tool: "bus_revoke_member" })).rejects.toMatchObject({ type: "bus", data: { code: "unavailable" } });
	});

	test("a call to a server that never answers fails after the limit, a bus_wait has its own", async () => {
		const b = bus();
		const fetchFn: BusPluginOptions["fetchFn"] = (url, init) =>
			url.endsWith("/bus_list_topics") ? new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))) : b.fetchFn(url, init);
		const { opencode } = await connected({ fetchFn, callLimitMs: 1 }, b);
		await expect(opencode.rpc("call", { tool: "bus_list_topics" })).rejects.toMatchObject({ type: "bus", message: expect.stringContaining("timed out"), data: {} });
		expect(await opencode.rpc("run", { tool: "bus_list_topics" })).toEqual({ isError: true, text: expect.stringContaining("timed out") });
		const waiting = opencode.rpc("run", { tool: "bus_wait", args: { timeoutSeconds: 60 } });
		b.streams[0]!.push(direct(1));
		expect(await waiting).toEqual({ isError: false, text: expect.stringContaining("body 1") });
	});

	test("an entry is published with its class once it is in the session", async () => {
		const { opencode, stream } = await connected();
		stream.push(direct(1, { class: "interrupt", critical: true }));
		await until(() => events(opencode, "entry").length === 1);
		expect(events(opencode, "entry")).toEqual([{ entry: { ...direct(1), class: "interrupt", critical: true }, deliverAs: "steer" }]);
		expect(opencode.admitted).toHaveLength(1);
	});

	describe("bus_wait through run", () => {
		test("a match is the result, is acknowledged and does not enter the session", async () => {
			const { opencode, b, stream } = await connected();
			const waiting = opencode.rpc("run", { tool: "bus_wait", args: { from: "worker-2", timeoutSeconds: 60 } });
			stream.push(direct(1));
			expect(await waiting).toEqual({ isError: false, text: expect.stringContaining("body 1") });
			await until(() => acks(b).length === 1);
			expect(opencode.admitted).toEqual([]);
		});

		test("a timeout is an empty list", async () => {
			const { opencode } = await connected();
			expect(await opencode.rpc("run", { tool: "bus_wait", args: { timeoutSeconds: 1 } })).toEqual({ isError: false, text: "[]" });
		});

		test("after the caller aborts, the next entry goes to the session", async () => {
			const { opencode, stream } = await connected();
			const caller = new AbortController();
			const waiting = opencode.rpc("run", { tool: "bus_wait", args: { timeoutSeconds: 60 } }, caller.signal);
			caller.abort();
			expect(await waiting).toEqual({ isError: false, text: "[]" });
			stream.push(direct(1));
			await until(() => isRead(opencode, "body 1"));
		});
	});
});
