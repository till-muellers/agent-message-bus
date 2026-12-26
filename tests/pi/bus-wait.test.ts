/** The model's `bus_wait` in pi: in the session's own stream, or at the server while another session holds it. */
import { describe, expect, test } from "bun:test";
import { callsTo, entry, errorResponse, fakeBus, type FakeBusOptions, liveStream, until, URL_ } from "../fakes.ts";
import { fakePi, load } from "./fake-pi.ts";
import { SERVER_TOOLS } from "../server-tools.ts";

const SETTINGS = { "agent-message-bus": { serverUrl: URL_, space: "demo", name: "worker-1", token: "amb_m_example" } };
const MEMBER = { kind: "member", name: "worker-1", space: "demo", spaces: [{ name: "demo", role: "member" }] };
const conflict = () => errorResponse(409, "conflict", "already connected");

/** A started session, busy with the tool call. `retry` lets a refused stream be tried again. */
async function started({ tools, ...options }: FakeBusOptions) {
	const bus = fakeBus({
		list: SERVER_TOOLS,
		...options,
		tools: {
			bus_whoami: () => Response.json({ result: MEMBER }),
			bus_list_participants: () => Response.json({ result: [{ name: "lead" }, { name: "worker-2" }] }),
			...tools,
		},
	});
	const signals: (AbortSignal | undefined)[] = [];
	const gate = Promise.withResolvers<void>();
	const fake = load(fakePi({ settings: SETTINGS, idle: false }), {
		fetchFn: (url, init) => {
			if (url.endsWith("/bus_wait")) signals.push(init.signal);
			return bus.fetchFn(url, init);
		},
		sleep: (_ms, signal) => Promise.race([gate.promise, new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()))]),
	});
	await fake.emit("session_start", { reason: "startup" });
	const wait = async (params: Record<string, unknown>, signal?: AbortSignal) => {
		const result = await fake.tools.get("bus_wait")!.execute("1", params, signal, undefined, fake.ctx as never);
		return result.content[0]?.type === "text" ? result.content[0].text : undefined;
	};
	return { fake, bus, signals, wait, retry: gate.resolve };
}

describe("bus_wait in the session's own stream", () => {
	async function streaming() {
		const stream = liveStream();
		const session = await started({ streams: [stream.response] });
		await stream.opened;
		return { ...session, stream };
	}

	test("a match is the tool's result, reaches the session no second time and is acknowledged", async () => {
		const { fake, bus, wait, stream } = await streaming();
		const waiting = wait({ from: "lead", timeoutSeconds: 60 });
		stream.push(entry(1, { from: "lead", body: "ship it" }));
		expect(await waiting).toContain("ship it");
		await until(() => callsTo(bus, "/bus_inbox_ack").length === 1);
		expect(callsTo(bus, "/bus_inbox_ack")[0]?.body).toEqual({ upTo: 1 });
		expect(fake.sent).toEqual([]);
		expect(callsTo(bus, "/bus_wait")).toEqual([]);
		await fake.emit("session_shutdown");
	});

	test("nothing within timeoutSeconds is []", async () => {
		const { fake, wait } = await streaming();
		const begun = performance.now();
		expect(await wait({ timeoutSeconds: 1 })).toBe("[]");
		expect(performance.now() - begun).toBeGreaterThan(900);
		await fake.emit("session_shutdown");
	});

	test("an aborted call ends with [] and takes no later entry", async () => {
		const { fake, wait, stream } = await streaming();
		const controller = new AbortController();
		const waiting = wait({ timeoutSeconds: 60 }, controller.signal);
		controller.abort();
		expect(await waiting).toBe("[]");
		stream.push(entry(1));
		await until(() => fake.sent.length === 1);
		await fake.emit("session_shutdown");
	});
});

describe("bus_wait while another session holds the stream", () => {
	test("the server is asked; the stream, once taken over, does not deliver the entry again but acknowledges it", async () => {
		const stream = liveStream();
		const { fake, bus, wait, retry } = await started({
			streams: [conflict, stream.response],
			tools: { bus_wait: () => Response.json({ result: [entry(1, { from: "lead", body: "ship it" })] }) },
		});
		await until(() => fake.notices.length > 0);
		expect(await wait({ from: "lead", timeoutSeconds: 60 })).toContain("ship it");
		expect(callsTo(bus, "/bus_wait").map(call => call.body)).toEqual([{ from: "lead", timeoutSeconds: 20 }]);
		expect(callsTo(bus, "/bus_inbox_ack")).toEqual([]);

		retry();
		await stream.opened;
		stream.push(entry(1, { from: "lead", body: "ship it" }));
		stream.push(entry(2, { from: "lead" }));
		await until(() => fake.sent.length === 1);
		expect(fake.sent[0]?.message.details.entryIds).toEqual([2]);
		expect(callsTo(bus, "/bus_inbox_ack").map(call => call.body)).toEqual([{ upTo: 1 }]);
		await fake.emit("session_shutdown");
	});

	test("the call's signal reaches the request to the server", async () => {
		const { fake, wait, signals } = await started({ streams: [conflict], tools: { bus_wait: () => new Promise<Response>(() => {}) } });
		await until(() => fake.notices.length > 0);
		const controller = new AbortController();
		void wait({ timeoutSeconds: 60 }, controller.signal);
		await until(() => signals.length === 1);
		expect(signals[0]?.aborted).toBe(false);
		controller.abort();
		expect(signals[0]?.aborted).toBe(true);
		await fake.emit("session_shutdown");
	});
});
