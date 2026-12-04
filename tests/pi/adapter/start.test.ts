/** The start: protocol, then the identity the bus confirms (`specs/pi-adapter/pi-config.feature` rule 5). */
import { describe, expect, test } from "bun:test";
import type { BusConfig } from "../../../extension/pi/adapter/config.ts";
import { startRuntime, type StartDeps } from "../../../extension/pi/adapter/start.ts";
import { createClient, type FetchLike } from "../../../extension/pi/lib/bus/client.ts";
import { errorResponse, fakeBus, type FakeBusOptions, URL_ } from "../../fakes.ts";

const CONFIG: BusConfig = {
	serverUrl: URL_,
	space: "demo",
	name: "worker-1",
	token: "t",
	tools: [],
	exposure: "direct",
	guide: "server",
	replyHints: true,
	staleTopicMessages: "deliver",
};

const whoami = (result: unknown) => ({ bus_whoami: () => Response.json({ result }) });
const MEMBER = { kind: "member", name: "worker-1", spaces: [{ name: "demo", role: "member" }] };

function deps(fetchFn: FetchLike, sleeps: number[] = []): StartDeps {
	return { client: createClient(fetchFn), fetchFn, sleep: async ms => void sleeps.push(ms), signal: new AbortController().signal };
}

const start = (options: FakeBusOptions, config: Partial<BusConfig> = {}) => startRuntime({ ...CONFIG, ...config }, deps(fakeBus(options).fetchFn));

describe("the bus must confirm the configured identity", () => {
	test("the configured member in its space connects with its role", async () => {
		expect(await start({ tools: whoami(MEMBER) })).toEqual({ kind: "connected", role: "member", tools: [] });
	});

	test("a leader of the space connects as leader", async () => {
		const leader = { kind: "leader", name: "worker-1", spaces: [{ name: "demo", role: "leader" }] };
		expect(await start({ tools: whoami(leader) })).toEqual({ kind: "connected", role: "leader", tools: [] });
	});

	test("a token of another agent is refused, naming both", async () => {
		const outcome = await start({ tools: whoami({ ...MEMBER, name: "worker-2" }) });
		expect(outcome).toEqual({ kind: "refused", notice: 'the token belongs to "worker-2", not to the configured name "worker-1"' });
	});

	test("a space the identity is not in is refused, naming it", async () => {
		expect(await start({ tools: whoami(MEMBER) }, { space: "other" })).toEqual({ kind: "refused", notice: '"worker-1" is not in the configured space "other"' });
	});

	test("a rejected token is refused", async () => {
		const outcome = await start({ tools: { bus_whoami: () => errorResponse(401, "unauthenticated", "invalid token") } });
		expect(outcome).toEqual({ kind: "refused", notice: "token rejected" });
	});

	test("a server older than the minimum protocol is refused with the core's notice", async () => {
		const outcome = await start({ protocol: "none", tools: whoami(MEMBER) });
		expect(outcome.kind === "refused" && outcome.notice).toContain("is too old (protocol none");
	});

	test("an unreachable server is retried after 1 s, doubling up to 30 s, until it answers", async () => {
		const bus = fakeBus({ tools: whoami(MEMBER) });
		let failures = 7;
		const fetchFn: FetchLike = (url, init) => (failures-- > 0 ? Promise.reject(new TypeError("fetch failed")) : bus.fetchFn(url, init));
		const sleeps: number[] = [];
		expect(await startRuntime(CONFIG, deps(fetchFn, sleeps))).toEqual({ kind: "connected", role: "member", tools: [] });
		expect(sleeps).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
	});

	test("the retries end with the runtime", async () => {
		const controller = new AbortController();
		const fetchFn: FetchLike = () => Promise.reject(new TypeError("fetch failed"));
		const sleep = async () => controller.abort();
		expect(await startRuntime(CONFIG, { client: createClient(fetchFn), fetchFn, sleep, signal: controller.signal })).toEqual({ kind: "aborted" });
	});
});
