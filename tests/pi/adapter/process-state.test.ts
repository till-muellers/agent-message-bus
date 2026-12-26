/** What survives when pi evaluates the package again: a reload or a new session in the same process. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { processState } from "../../../extension/pi/adapter/process-state.ts";
import { callsTo, entry, fakeBus, liveStream, until, URL_ } from "../../fakes.ts";
import { fakePi, load } from "../fake-pi.ts";
import { SERVER_TOOLS } from "../../server-tools.ts";

const SLOT = Symbol.for("@till-muellers/agent-message-bus-pi/process-state");
const forget = () => void Reflect.deleteProperty(globalThis, SLOT);
beforeEach(forget);
afterEach(forget);

describe("the process state", () => {
	test("the first load reads the fallback variables and removes them; every later load gets the same state", () => {
		const env: NodeJS.ProcessEnv = { AGENT_BUS_URL: URL_, AGENT_BUS_TOKEN: "amb_m_env", PATH: "/bin" };
		const first = processState(env);
		expect(first).toEqual({ env: { url: URL_, token: "amb_m_env" } });
		expect(env).toEqual({ PATH: "/bin" });
		expect(processState(env)).toBe(first);
	});

	test("a new session after a shutdown keeps the fallback and the time of the first stream", async () => {
		const MEMBER = { kind: "member", name: "worker-1", space: "demo", spaces: [{ name: "demo", role: "member" }] };
		const [first, second] = [liveStream(), liveStream()];
		const bus = fakeBus({
			list: SERVER_TOOLS,
			streams: [first.response, second.response],
			tools: { bus_whoami: () => Response.json({ result: MEMBER }), bus_list_participants: () => Response.json({ result: [{ name: "lead" }] }) },
		});
		const env: NodeJS.ProcessEnv = { AGENT_BUS_URL: URL_, AGENT_BUS_TOKEN: "amb_m_env" };
		const settings = { "agent-message-bus": { space: "demo", name: "worker-1", staleTopicMessages: "ack-unseen" } };
		const session = async (now: string) => {
			const fake = load(fakePi({ settings }), { fetchFn: bus.fetchFn, state: undefined, env, now: () => Date.parse(now) });
			await fake.emit("session_start", { reason: "startup" });
			return fake;
		};
		const before = await session("2026-11-08T10:00:00Z");
		await first.opened;
		await before.emit("session_shutdown", { reason: "new" });

		const after = await session("2026-11-08T12:00:00Z");
		await second.opened;
		second.push(entry(1, { type: "topic_message", topic: "dev", createdAt: "2026-11-08T09:00:00Z" }));
		second.push(entry(2, { type: "topic_message", topic: "dev", createdAt: "2026-11-08T11:00:00Z" }));
		await until(() => after.sent.length > 0);
		expect(after.sent.map(({ message }) => message.details.entryIds)).toEqual([[2]]);
		expect(callsTo(bus, "/v1/inbox/stream").map(call => call.auth)).toEqual(["Bearer amb_m_env", "Bearer amb_m_env"]);
		await after.emit("session_shutdown", { reason: "quit" });
	});
});
