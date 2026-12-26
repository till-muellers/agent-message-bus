/** The pi adapter wired into a fake pi against the fake bus (`specs/pi-adapter/*.feature`). */
import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchLike, RemoteTool } from "../../extension/client/bus/client.ts";
import type { Entry } from "../../extension/client/bus/entry.ts";
import type { JsonSchema } from "../../extension/client/bus/json-schema.ts";
import { LEDGER_TOOLS } from "../../extension/client/session/ledger.ts";
import { callsTo, entry, errorResponse, fakeBus, type FakeBusOptions, fakeEvents, liveStream, until, URL_, useTempDirs } from "../fakes.ts";
import { type FakePi, fakePi, type FakePiOptions, freshState, load } from "./fake-pi.ts";

const tempDir = useTempDirs();
const TOKEN = "amb_m_secret_token";
const SETTINGS = { "agent-message-bus": { serverUrl: URL_, space: "demo", name: "worker-1", token: TOKEN } };
const SEND: JsonSchema = { type: "object", properties: { space: { type: "string" }, to: { type: "string" }, body: { type: "string" } }, required: ["space", "to", "body"], additionalProperties: false };
const TOPIC: JsonSchema = { type: "object", properties: { space: { type: "string" }, topic: { type: "string" } }, required: ["space", "topic"], additionalProperties: false };
const WAIT: JsonSchema = { type: "object", properties: { after: { type: "integer" }, from: { type: "string" }, timeoutSeconds: { type: "integer" } }, additionalProperties: false };
const LIST: RemoteTool[] = LEDGER_TOOLS.map(name => ({ name, description: name, inputSchema: name === "bus_wait" ? WAIT : name.includes("topic") ? TOPIC : SEND }));
const MEMBER = { kind: "member", name: "worker-1", space: "demo", spaces: [{ name: "demo", role: "member" }] };

/** A bus that knows worker-1 in demo; `stream` is the one inbox stream it serves. */
function bus(options: FakeBusOptions = {}) {
	const stream = liveStream();
	const fake = fakeBus({
		list: LIST,
		streams: [stream.response],
		...options,
		tools: {
			bus_whoami: () => Response.json({ result: MEMBER }),
			bus_list_participants: () => Response.json({ result: [{ name: "lead", role: "leader" }, { name: "worker-1", role: "member" }, { name: "worker-2", role: "member" }] }),
			...options.tools,
		},
	});
	return { ...fake, stream };
}

type Bus = ReturnType<typeof bus>;

async function started(options: FakePiOptions = {}, b: Bus = bus(), extra: Parameters<typeof load>[1] = {}): Promise<FakePi> {
	const fake = load(fakePi({ settings: SETTINGS, ...options }), { fetchFn: b.fetchFn, ...extra });
	await fake.emit("session_start", { reason: "startup" });
	return fake;
}

async function streaming(options: FakePiOptions = {}, extra: Parameters<typeof load>[1] = {}) {
	const b = bus();
	const fake = await started(options, b, extra);
	await b.stream.opened;
	return { fake, b };
}

const direct = (id: number, extra: Partial<Entry> = {}) => entry(id, { from: "worker-2", body: "check the schema", ...extra });

describe("settings", () => {
	test("a complete key registers the tools, then opens the stream as the configured agent", async () => {
		const b = bus();
		const fake = await started({}, b);
		await b.stream.opened;
		expect([...fake.tools.keys()]).toEqual(LEDGER_TOOLS);
		const order = b.calls.map(call => call.url.slice(URL_.length));
		expect(order.indexOf("/v1/tools")).toBeLessThan(order.indexOf("/v1/inbox/stream"));
		expect(callsTo(b, "/v1/inbox/stream")[0]!.auth).toBe(`Bearer ${TOKEN}`);
	});

	test("no key and no fallback leave the extension silent: no tool, no stream, no notice", async () => {
		const b = bus();
		const fake = await started({ settings: { theme: "dark" } }, b);
		await Bun.sleep(5);
		expect(fake.tools.size).toBe(0);
		expect(b.calls).toEqual([]);
		expect(fake.notices).toEqual([]);
	});

	test("an invalid key is warned once per problem and nothing starts", async () => {
		const b = bus();
		const fake = await started({ settings: { "agent-message-bus": { serverUrl: URL_, name: "worker-1", token: TOKEN, spcae: "demo" } } }, b);
		expect(fake.notices).toEqual([{ message: "agent-message-bus.spcae: unknown key", level: "warning" }]);
		expect(b.calls).toEqual([]);
	});

	test("without a UI the warnings go to stderr", async () => {
		const stderr = spyOn(console, "error").mockImplementation(() => {});
		try {
			const fake = await started({ mode: "print", settings: { "agent-message-bus": { serverUrl: URL_, name: "worker-1", token: TOKEN } } });
			expect(stderr).toHaveBeenCalledWith("agent-message-bus.space: required");
			expect(fake.notices).toEqual([]);
		} finally {
			stderr.mockRestore();
		}
	});

	test("the fallback variables configure the url and the token", async () => {
		const b = bus();
		const settings = { "agent-message-bus": { space: "demo", name: "worker-1" } };
		await started({ settings }, b, { state: freshState({ url: URL_, token: "amb_m_env" }) });
		await b.stream.opened;
		expect(callsTo(b, "/v1/inbox/stream")[0]!.auth).toBe("Bearer amb_m_env");
	});

	test("a run without tools (--no-tools) stays off the bus: no request, no stream, no inbox, companions refused", async () => {
		const b = bus();
		const fake = await started({ noTools: true }, b);
		await Bun.sleep(5);
		expect(b.calls).toEqual([]);
		expect(fake.tools.size).toBe(0);
		expect(fake.notices).toEqual([]);
		const { promise, resolve, reject } = Promise.withResolvers<unknown>();
		fake.events.emit("agent-bus:call", { tool: "bus_send_direct", args: { to: "worker-2", body: "x" }, resolve, reject });
		await expect(promise).rejects.toThrow("the bus extension is not active");
		await fake.commands.get("agent-message-bus")?.handler("", fake.ctx);
		expect(fake.notices.at(-1)?.message).toStartWith("agent-message-bus: inactive, this run has no tools (--no-tools)\n");
	});

	test("a token of another agent keeps the extension inactive with a notice naming both", async () => {
		const b = bus({ tools: { bus_whoami: () => Response.json({ result: { ...MEMBER, name: "worker-2" } }) } });
		const fake = await started({}, b);
		await until(() => fake.notices.length > 0);
		expect(fake.notices[0]!.message).toBe('agent-message-bus: the token belongs to "worker-2", not to the configured name "worker-1"');
		expect(fake.tools.size).toBe(0);
		expect(callsTo(b, "/v1/inbox/stream")).toEqual([]);
	});
});

/** A fetch that holds every request to a path ending in `suffix` until `release()`. */
function holding(fetchFn: FetchLike, suffix: string) {
	const gate = Promise.withResolvers<void>();
	let held = 0;
	const wrapped: FetchLike = async (url, init) => {
		if (url.endsWith(suffix)) {
			held++;
			await gate.promise;
		}
		return fetchFn(url, init);
	};
	return { fetchFn: wrapped, release: () => gate.resolve(), held: () => held };
}

describe("the start and the end of a session", () => {
	test.each(["/v1/tools/bus_whoami", "/v1/guide", "/v1/tools"])("a session that ends while the start waits for %s touches pi no more", async suffix => {
		const b = bus();
		const hold = holding(b.fetchFn, suffix);
		const fake = await started({}, b, { fetchFn: hold.fetchFn });
		await until(() => hold.held() > 0);
		await fake.emit("session_shutdown", { reason: "reload" });
		hold.release();
		await Bun.sleep(20);
		expect(fake.staleUses).toEqual([]);
		expect(fake.tools.size).toBe(0);
		expect(callsTo(b, "/v1/inbox/stream")).toEqual([]);
	});

	test("a failed tool list is retried like an unreachable server", async () => {
		let failures = 2;
		const b = bus();
		const fetchFn: FetchLike = (url, init) => (url.endsWith("/v1/tools") && failures-- > 0 ? Promise.resolve(errorResponse(503, "unavailable", "starting")) : b.fetchFn(url, init));
		const fake = await started({}, b, { fetchFn });
		await b.stream.opened;
		expect(fake.tools.size).toBe(LEDGER_TOOLS.length);
		expect(fake.notices).toEqual([]);
	});
});

describe("/agent-message-bus", () => {
	const run = (fake: FakePi, args: string) => fake.commands.get("agent-message-bus")?.handler(args, fake.ctx);

	test("it shows the settings and the state, the token only as <set>", async () => {
		const { fake } = await streaming();
		await run(fake, "");
		const shown = fake.notices.at(-1)?.message ?? "";
		expect(shown).toStartWith("agent-message-bus: active, inbox connected\n");
		expect(shown).toContain('"token": "<set>"');
		expect(shown).not.toContain(TOKEN);
	});

	test("set writes the own key of the user file and reloads; an invalid value neither writes nor reloads", async () => {
		const dir = await tempDir();
		const before = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = dir;
		try {
			const fake = await started({ settings: {} });
			await run(fake, "set replyHints false");
			expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual({ "agent-message-bus": { replyHints: false } });
			expect(fake.state.reloads).toBe(1);
			await run(fake, "set exposure everywhere");
			expect(fake.notices.at(-1)).toEqual({ message: "agent-message-bus.exposure: must be equal to one of the allowed values", level: "error" });
			expect(fake.state.reloads).toBe(1);
		} finally {
			if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = before;
		}
	});

	test("a project write needs trust; reload reloads", async () => {
		const fake = await started({ settings: {}, trusted: false });
		await run(fake, "set space other --project");
		expect(fake.notices.at(-1)?.message).toBe("agent-message-bus: the project is not trusted; its settings are not written");
		await run(fake, "reload");
		expect(fake.state.reloads).toBe(1);
	});
});

describe("tools", () => {
	test("a call fills in the configured space; a space from the model is refused and nothing is sent", async () => {
		const { fake, b } = await streaming();
		const send = fake.tools.get("bus_send_direct");
		await send?.execute("1", { to: "worker-2", body: "schema ready" }, undefined, undefined, fake.ctx as never);
		expect(callsTo(b, "/v1/tools/bus_send_direct").map(call => call.body)).toEqual([{ to: "worker-2", body: "schema ready", space: "demo" }]);
		await expect(send?.execute("2", { space: "other", to: "worker-2", body: "x" }, undefined, undefined, fake.ctx as never)).rejects.toThrow("invalid:");
		expect(callsTo(b, "/v1/tools/bus_send_direct")).toHaveLength(1);
	});

	test("deferred exposure registers the tools without activating them", async () => {
		const { fake } = await streaming({ settings: { "agent-message-bus": { ...SETTINGS["agent-message-bus"], exposure: "deferred" } } });
		expect(fake.tools.size).toBe(LEDGER_TOOLS.length);
		expect(fake.active.size).toBe(0);
	});
});

describe("delivery", () => {
	test("a direct message is steered with triggerTurn: it steers a busy session and wakes an idle one", async () => {
		const { fake, b } = await streaming();
		b.stream.push(direct(1));
		await until(() => fake.sent.length === 1);
		const { message, options } = fake.sent[0]!;
		expect(options).toEqual({ deliverAs: "steer", triggerTurn: true });
		expect(message.customType).toBe("agent-bus");
		expect(message.display).toBe(true);
		expect(message.details.entryIds).toEqual([1]);
		expect(message.content).toContain("demo · direct · from worker-2");
		expect(message.content).toContain('Reply: bus_send_direct {to: "worker-2"}.');
	});

	test("print mode never starts a run from the bus", async () => {
		const { fake, b } = await streaming({ mode: "print" });
		b.stream.push(direct(1));
		await until(() => fake.sent.length === 1);
		expect(fake.sent[0]!.options).toEqual({ deliverAs: "nextTurn", triggerTurn: false });
	});

	test("a deferred entry does not wake an idle session", async () => {
		const { fake, b } = await streaming();
		b.stream.push(entry(1, { type: "topic_closed", topic: "dev", class: "deferred" }));
		await until(() => fake.sent.length === 1);
		expect(fake.sent[0]!.options).toEqual({ deliverAs: "nextTurn", triggerTurn: false });
	});

	test("reply hints can be switched off", async () => {
		const { fake, b } = await streaming({ settings: { "agent-message-bus": { ...SETTINGS["agent-message-bus"], replyHints: false } } });
		b.stream.push(direct(1));
		await until(() => fake.sent.length === 1);
		expect(fake.sent[0]!.message.content).not.toContain("Reply:");
	});

	test("an entry is acked only after a model request carried it, and the context block goes first", async () => {
		const { fake, b } = await streaming();
		b.stream.push(direct(1));
		await until(() => fake.sent.length === 1);
		expect(callsTo(b, "/v1/tools/bus_inbox_ack")).toEqual([]);
		const request = [{ role: "custom", customType: "agent-bus", details: fake.sent[0]!.message.details }];
		const [result] = (await fake.emit("context", { messages: request })) as { messages: { customType: string; content: string }[] }[];
		expect(result!.messages[0]!.customType).toBe("agent-bus-context");
		expect(result!.messages[0]!.content).toContain("You are member `worker-1`");
		expect(result!.messages[0]!.content).toContain("Every bus tool acts in space `demo`.");
		await until(() => callsTo(b, "/v1/tools/bus_inbox_ack").length === 1);
		expect(callsTo(b, "/v1/tools/bus_inbox_ack")[0]!.body).toEqual({ upTo: 1 });
	});

	test("with deferred exposure the context block names no tool and carries no guide", async () => {
		const b = bus();
		const fake = await started({ settings: { "agent-message-bus": { ...SETTINGS["agent-message-bus"], exposure: "deferred" } } }, b);
		await b.stream.opened;
		const [result] = (await fake.emit("context", { messages: [] })) as { messages: { customType: string; content: string }[] }[];
		const block = result!.messages[0]!.content;
		expect(block).toContain("You are member `worker-1`");
		expect(block).toContain("End your turn: bus entries start a turn by themselves.");
		expect(LEDGER_TOOLS.filter(name => block.includes(name))).toEqual([]);
		expect(block).not.toContain("bus tool");
		expect(block).not.toContain("GUIDE");
		expect(callsTo(b, "/v1/guide")).toEqual([]);
	});

	test("a second session of the agent gets a notice and keeps working tools", async () => {
		const b = bus({ streams: [() => errorResponse(409, "conflict", "already connected")] });
		const seen: unknown[] = [];
		const events = fakeEvents();
		events.on("agent-bus:connection", data => void seen.push(data));
		// The loop waits for its next try until the session ends, so the fake's 401 after its last stream never comes.
		const sleep = (_ms: number, signal: AbortSignal) => new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));
		const fake = await started({ events }, b, { sleep });
		await until(() => fake.notices.length > 0);
		expect(fake.notices[0]!.message).toBe("agent-message-bus: another session is already connected as worker-1; inbox not delivered here");
		expect(seen).toContainEqual({ state: "conflict", agent: "worker-1", space: "demo" });
		await fake.tools.get("bus_list_topics")?.execute("1", {}, undefined, undefined, fake.ctx as never);
		expect(callsTo(b, "/v1/tools/bus_list_topics")).toHaveLength(1);
		await fake.emit("session_shutdown", { reason: "quit" });
	});

	test("a revoked token stops the stream and deactivates the tools", async () => {
		const b = bus({ streams: [() => errorResponse(401, "unauthenticated", "invalid token")] });
		const fake = await started({}, b);
		await until(() => fake.notices.some(notice => notice.message.includes("token rejected")));
		expect(fake.notices).toEqual([{ message: "agent-message-bus: token rejected; bus tools deactivated", level: "warning" }]);
		expect(fake.active.size).toBe(0);
		await expect(fake.tools.get("bus_list_topics")?.execute("1", {}, undefined, undefined, fake.ctx as never)).rejects.toThrow("unavailable:");
	});

	test("bus_wait ends early with [] when another entry arrives, which follows as a steer", async () => {
		const { fake, b } = await streaming({ idle: false });
		const wait = fake.tools.get("bus_wait")?.execute("1", { timeoutSeconds: 60, from: "lead" }, undefined, undefined, fake.ctx as never);
		b.stream.push(direct(1));
		expect((await wait)?.content).toEqual([{ type: "text", text: "[]" }]);
		expect(fake.sent.map(sent => sent.message.details.entryIds)).toEqual([[1]]);
	});

	test("ack-unseen drops a topic message from before the first stream open and acks it; a direct message is delivered", async () => {
		const settings = { "agent-message-bus": { ...SETTINGS["agent-message-bus"], staleTopicMessages: "ack-unseen" } };
		const now = Date.parse("2026-11-08T10:00:10Z");
		const { fake, b } = await streaming({ settings }, { now: () => now });
		b.stream.push(entry(1, { type: "topic_message", topic: "dev", from: "worker-2", createdAt: "2026-11-08T10:00:00Z" }));
		b.stream.push(direct(2, { createdAt: "2026-11-08T10:00:01Z" }));
		await until(() => fake.sent.length === 1);
		expect(fake.sent[0]!.message.details.entryIds).toEqual([2]);
		await until(() => callsTo(b, "/v1/tools/bus_inbox_ack").length === 1);
		expect(callsTo(b, "/v1/tools/bus_inbox_ack")[0]!.body).toEqual({ upTo: 1 });
	});

	test("session end closes the stream and touches nothing else on the bus", async () => {
		const { fake, b } = await streaming();
		await fake.emit("session_shutdown", { reason: "quit" });
		b.stream.push(direct(1));
		await Bun.sleep(5);
		expect(fake.sent).toEqual([]);
		const writes = b.calls.filter(call => /unsubscribe|leave|ack/.test(call.url));
		expect(writes).toEqual([]);
	});
});

describe("companions", () => {
	/** Emits `agent-bus:call` and returns its promise. */
	function callBus(fake: FakePi, tool: string, args: Record<string, unknown>): Promise<unknown> {
		const { promise, resolve, reject } = Promise.withResolvers<unknown>();
		fake.events.emit("agent-bus:call", { tool, args, resolve, reject });
		return promise;
	}

	test("a companion subscribes outside a tool call, also to a tool the model does not have and during shutdown", async () => {
		const settings = { "agent-message-bus": { ...SETTINGS["agent-message-bus"], tools: ["bus_wait"] } };
		const { fake, b } = await streaming({ settings });
		await fake.emit("session_shutdown", { reason: "quit" });
		await callBus(fake, "bus_unsubscribe_topic", { topic: "dev" });
		expect(callsTo(b, "/v1/tools/bus_unsubscribe_topic")[0]).toMatchObject({ body: { topic: "dev", space: "demo" }, auth: `Bearer ${TOKEN}` });
	});

	test("only ledger tools are callable, and only while active", async () => {
		const { fake, b } = await streaming();
		await expect(callBus(fake, "bus_revoke_member", { name: "worker-2" })).rejects.toThrow("bus_revoke_member is not a tool of this extension");
		expect(callsTo(b, "/v1/tools/bus_revoke_member")).toEqual([]);
		const silent = await started({ settings: {} });
		await expect(callBus(silent, "bus_send_direct", { to: "worker-2", body: "x" })).rejects.toThrow("the bus extension is not active");
	});

	test("handed-over entries and connection changes are published, never with the token", async () => {
		const events = fakeEvents();
		const seen: unknown[] = [];
		for (const channel of ["agent-bus:entry", "agent-bus:connection"]) events.on(channel, data => void seen.push(data));
		const { fake, b } = await streaming({ events });
		b.stream.push(direct(1));
		await until(() => fake.sent.length === 1);
		expect(seen).toContainEqual({ state: "connected", agent: "worker-1", space: "demo" });
		expect(seen).toContainEqual({ entry: direct(1), deliverAs: "steer" });
		expect(JSON.stringify([seen, fake.notices, fake.sent])).not.toContain(TOKEN);
	});

	test("a second loaded copy defers to the first", async () => {
		const b = bus();
		const fake = fakePi({ settings: SETTINGS });
		load(fake, { fetchFn: b.fetchFn });
		load(fake, { fetchFn: b.fetchFn });
		await fake.emit("session_start", { reason: "startup" });
		await b.stream.opened;
		expect(callsTo(b, "/v1/inbox/stream")).toHaveLength(1);
	});
});
