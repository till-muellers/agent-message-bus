/** A bus session against the fake bus and a recording host: what every harness can rely on. */
import { afterEach, describe, expect, test } from "bun:test";
import {
	abortableSleep,
	type BusConfig,
	type BusHost,
	type BusTool,
	createClient,
	type FetchLike,
	LEDGER_TOOLS,
	type ProcessState,
	type SessionPhase,
} from "../../../extension/client/index.ts";
import { type BusSession, createBusSession } from "../../../extension/client/session/runtime.ts";
import { callsTo, entry, errorResponse, fakeBus, type FakeBusOptions, liveStream, noSleep, until, URL_ } from "../../fakes.ts";
import { SERVER_TOOLS } from "../../server-tools.ts";

const CONFIG: BusConfig = {
	serverUrl: URL_,
	space: "demo",
	name: "worker-1",
	token: "amb_m_secret_token",
	tools: LEDGER_TOOLS,
	exposure: "direct",
	guide: "server",
	replyHints: true,
	staleTopicMessages: "deliver",
};
const MEMBER = { kind: "member", name: "worker-1", space: "demo", spaces: [{ name: "demo", role: "member" }] };
const PARTICIPANTS = [{ name: "lead", role: "leader" }, { name: "worker-1", role: "member" }];

function bus(options: FakeBusOptions = {}) {
	return fakeBus({
		list: SERVER_TOOLS,
		...options,
		tools: {
			bus_whoami: () => Response.json({ result: MEMBER }),
			bus_list_participants: () => Response.json({ result: PARTICIPANTS }),
			...options.tools,
		},
	});
}

/** Records every call of the session in order. */
function recordingHost() {
	const calls: [method: string, ...unknown[]][] = [];
	const host: BusHost & { now: SessionPhase; tools: BusTool[] } = {
		now: "interactive-idle",
		tools: [],
		phase: () => host.now,
		handOver(message, cls, phase) {
			calls.push(["handOver", message.details.entryIds, cls, phase]);
			return "steered";
		},
		offerTools(tools, exposure) {
			host.tools = tools;
			calls.push(["offerTools", tools.map(tool => tool.name), exposure]);
		},
		withdrawTools: names => void calls.push(["withdrawTools", names]),
		entry: ({ id }, deliverAs) => void calls.push(["entry", id, deliverAs]),
		connection: state => void calls.push(["connection", state]),
		contextLines: (space, exposure) => [`${exposure} tools in ${space}`],
		report: message => void calls.push(["report", message]),
	};
	const of = (method: string) => calls.filter(call => call[0] === method).map(call => call.slice(1));
	return { host, calls, of };
}

const sessions: BusSession[] = [];
afterEach(() => {
	for (const session of sessions.splice(0)) session.stop();
});

function start(b: { fetchFn: FetchLike }, config: Partial<BusConfig> = {}, { state = {} as ProcessState, sleep = noSleep as typeof abortableSleep, now = Date.now } = {}) {
	const recorded = recordingHost();
	const session = createBusSession({ config: { ...CONFIG, ...config }, client: createClient(b.fetchFn), fetchFn: b.fetchFn, sleep, state, now, host: recorded.host });
	sessions.push(session);
	return { ...recorded, session };
}

const acks = (b: ReturnType<typeof fakeBus>) => callsTo(b, "/v1/tools/bus_inbox_ack").map(call => call.body);

describe("the start", () => {
	test("the tools are offered once, before the stream opens and the connection is reported", async () => {
		const stream = liveStream();
		const { calls, session } = start(bus({ streams: [stream.response] }));
		expect(session.connection()).toBeUndefined();
		await stream.opened;
		expect(calls).toEqual([
			["offerTools", LEDGER_TOOLS, "direct"],
			["connection", "connected"],
		]);
		expect(session.connection()).toBe("connected");
		expect(session.status()).toBe("active, inbox connected");
	});

	test("a refused start reports why and offers nothing", async () => {
		const { calls, session } = start(bus({ protocol: 1 }));
		await until(() => calls.length > 0);
		expect(calls).toEqual([["report", `the server at ${URL_} is too old (protocol 1, this plugin needs 2); upgrade the agent-message-bus server`]]);
		expect(session.block()).toBeUndefined();
	});
});

describe("the context block", () => {
	const blockOf = async (config: Partial<BusConfig>, options: FakeBusOptions = {}) => {
		const stream = liveStream();
		const b = bus({ streams: [stream.response], ...options });
		const started = start(b, config);
		await stream.opened;
		return { ...started, b, block: started.session.block() };
	};

	test("it carries the identity, the host's lines and the guide", async () => {
		const { block } = await blockOf({});
		expect(block).toContain("You are member `worker-1`");
		expect(block).toContain("direct tools in demo");
		expect(block).toContain("GUIDE");
	});

	test("guide: off neither asks for the guide nor shows it", async () => {
		const { b, block } = await blockOf({ guide: "off" });
		expect(callsTo(b, "/v1/guide")).toEqual([]);
		expect(block).toContain("direct tools in demo");
		expect(block).not.toContain("GUIDE");
	});

	test("a guide that fails to load is reported; the session works without it", async () => {
		const { of, block } = await blockOf({}, { guide: () => errorResponse(500, "internal", "no guide today") });
		expect(of("report")).toEqual([["guide not loaded: internal: no guide today"]]);
		expect(of("connection")).toEqual([["connected"]]);
		expect(block).toContain("You are member `worker-1`");
	});
});

describe("the inbox", () => {
	test("each entry goes to the host with its class and the phase, then to the other plugins with the host's word", async () => {
		const stream = liveStream();
		const { host, of, calls } = start(bus({ streams: [stream.response] }));
		await stream.opened;
		stream.push(entry(1));
		await until(() => of("entry").length === 1);
		host.now = "interactive-busy";
		stream.push(entry(2, { critical: true, class: "interrupt" }));
		stream.push(entry(3, { type: "topic_closed", topic: "dev", class: "deferred" }));
		await until(() => of("entry").length === 3);
		expect(calls.slice(2)).toEqual([
			["handOver", [1], "queue", "interactive-idle"],
			["entry", 1, "steered"],
			["handOver", [2], "interrupt", "interactive-busy"],
			["entry", 2, "steered"],
			["handOver", [3], "deferred", "interactive-busy"],
			["entry", 3, "steered"],
		]);
	});

	test("a reconnect replays what was not consumed; it is not handed over twice and still acknowledged", async () => {
		const [first, second] = [liveStream(), liveStream()];
		const b = bus({ streams: [first.response, second.response] });
		const { of, session } = start(b);
		await first.opened;
		first.push(entry(1));
		first.push(entry(2));
		await until(() => of("handOver").length === 2);
		session.consume([1]);
		await until(() => acks(b).length === 1);
		first.close();
		await second.opened;
		expect(of("connection")).toEqual([["connected"], ["retrying"], ["connected"]]);
		second.push(entry(2));
		second.push(entry(3));
		await until(() => of("handOver").length === 3);
		expect(of("handOver").map(([ids]) => ids)).toEqual([[1], [2], [3]]);
		session.consume([2, 3]);
		await until(() => acks(b).length === 2);
		expect(acks(b)).toEqual([{ upTo: 1 }, { upTo: 3 }]);
	});

	test("an entry the host refuses is never acknowledged", async () => {
		const stream = liveStream();
		const b = bus({ streams: [stream.response] });
		const { host, of, session } = start(b, {}, { sleep: abortableSleep });
		await stream.opened;
		host.handOver = () => {
			throw new Error("the session is gone");
		};
		stream.push(entry(1));
		await until(() => of("report").length > 0);
		expect(of("report")).toEqual([["the session is gone"]]);
		expect(of("entry")).toEqual([]);
		session.consume([2]);
		expect(acks(b)).toEqual([]);
	});

	test("a rejected token withdraws the tools and logs out", async () => {
		const { calls, of, session } = start(bus({ streams: [] }), { tools: ["bus_send_direct", "bus_wait"] });
		await until(() => of("report").length > 0);
		expect(calls).toEqual([
			["offerTools", ["bus_send_direct", "bus_wait"], "direct"],
			["withdrawTools", ["bus_send_direct", "bus_wait"]],
			["connection", "logged-out"],
			["report", "token rejected; bus tools deactivated"],
		]);
		expect(session.connection()).toBe("logged-out");
		expect(session.status()).toBe("inactive: token rejected");
	});

	test("after stop the host hears nothing more, but calls still work", async () => {
		const stream = liveStream();
		const b = bus({ streams: [stream.response], tools: { bus_unsubscribe_topic: () => Response.json({ result: { ok: true } }) } });
		const { calls, session } = start(b);
		await stream.opened;
		session.stop();
		const before = calls.length;
		stream.push(entry(1));
		stream.close();
		expect(await session.call("bus_unsubscribe_topic", { topic: "dev" })).toEqual({ ok: true });
		await Bun.sleep(5);
		expect(calls).toHaveLength(before);
	});
});

describe("calls of other plugins", () => {
	const connected = async (options: FakeBusOptions = {}) => {
		const stream = liveStream();
		const b = bus({ streams: [stream.response], ...options });
		const started = start(b, { tools: ["bus_wait"] });
		await stream.opened;
		return { ...started, b, stream };
	};

	test("call returns the server's data and run the text the model reads, also for a tool that is not offered", async () => {
		const receipt = { ok: true, receipts: [{ to: "lead", delivery: "live" }] };
		const { session, b } = await connected({ tools: { bus_send_direct: () => Response.json({ result: receipt }) } });
		expect(await session.call("bus_send_direct", { to: "lead", body: "done" })).toEqual(receipt);
		expect(await session.run("bus_send_direct", { to: "lead", body: "done" })).toEqual({ isError: false, text: "Delivered to lead." });
		expect(callsTo(b, "/v1/tools/bus_send_direct")[0]?.body).toEqual({ to: "lead", body: "done", space: "demo" });
	});

	test("an error is thrown by call with its code and worded by run", async () => {
		const { session } = await connected({ tools: { bus_send_direct: () => errorResponse(404, "not_found", "no such participant") } });
		await expect(session.call("bus_send_direct", { to: "x", body: "y" })).rejects.toMatchObject({ name: "BusError", code: "not_found" });
		expect(await session.run("bus_send_direct", { to: "x", body: "y" })).toEqual({ isError: true, text: "not_found: no such participant" });
		expect(await session.run("bus_whoami", {})).toEqual({ isError: true, text: "unavailable: bus_whoami is not a tool of this extension" });
	});

	test("run waits with bus_wait and ends with the caller's signal", async () => {
		const { session, stream, of } = await connected();
		const waiting = session.run("bus_wait", { from: "lead", timeoutSeconds: 60 });
		stream.push(entry(1, { body: "go" }));
		expect(await waiting).toEqual({ isError: false, text: expect.stringContaining("go") });
		expect(of("handOver")).toEqual([]);
		const controller = new AbortController();
		const aborted = session.run("bus_wait", { timeoutSeconds: 60 }, controller.signal);
		controller.abort();
		expect(await aborted).toEqual({ isError: false, text: "[]" });
	});
});
