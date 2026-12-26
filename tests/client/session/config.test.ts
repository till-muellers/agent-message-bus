/** The settings object of a bus session (`specs/pi-adapter/pi-config.feature` rules 1-3). */
import { describe, expect, test } from "bun:test";
import { type ConfigResult, loadConfig, resolveConfigValue } from "../../../extension/client/session/config.ts";

const COMPLETE = { serverUrl: "https://bus.example.org/", space: "demo", name: "worker-1", token: "amb_m_example" };

function valid(result: ConfigResult) {
	if (result.kind !== "valid") throw new Error(`expected a valid configuration, got ${JSON.stringify(result)}`);
	return result.config;
}

function problems(result: ConfigResult): string[] {
	return result.kind === "invalid" ? result.problems : [];
}

describe("the settings name the identity", () => {
	test("a complete key gives the configuration with the defaults", () => {
		expect(valid(loadConfig(COMPLETE, {}, {}))).toEqual({
			serverUrl: "https://bus.example.org",
			space: "demo",
			name: "worker-1",
			token: "amb_m_example",
			tools: [
				"bus_send_direct",
				"bus_list_topics",
				"bus_create_topic",
				"bus_subscribe_topic",
				"bus_unsubscribe_topic",
				"bus_send_topic",
				"bus_list_topic_subscribers",
				"bus_close_topic",
				"bus_list_participants",
				"bus_space_overview",
				"bus_wait",
			],
			exposure: "direct",
			guide: "server",
			replyHints: true,
			staleTopicMessages: "deliver",
		});
	});

	test("no key and no fallback variable leaves the extension silent", () => {
		expect(loadConfig(undefined, {}, {})).toEqual({ kind: "absent" });
	});

	test.each([
		[{ ...COMPLETE, space: undefined }, "agent-message-bus.space"],
		[{ ...COMPLETE, spcae: "demo" }, "agent-message-bus.spcae"],
		[{ ...COMPLETE, exposure: "everywhere" }, "agent-message-bus.exposure"],
		[{ ...COMPLETE, tools: "bus_wait" }, "agent-message-bus.tools"],
	])("an invalid key %# deactivates with a warning naming %s and no value", (key, path) => {
		const found = problems(loadConfig(key, {}, {}));
		expect(found.some(problem => problem.startsWith(`${path}:`))).toBe(true);
		for (const value of ["amb_m_example", "bus.example.org", "worker-1", "everywhere"]) expect(found.join("\n")).not.toContain(value);
	});
});

describe("the token is a literal or an environment reference, with AGENT_BUS_* as the last fallback", () => {
	test.each([
		["${WORKER_1_BUS_TOKEN}", "amb_m_example"],
		["$WORKER_1_BUS_TOKEN", "amb_m_example"],
		["pre-${WORKER_1_BUS_TOKEN}", "pre-amb_m_example"],
		["amb_$$x", "amb_$x"],
		["amb_m_literal", "amb_m_literal"],
	])("%s resolves to %s", (value, token) => {
		const settings = { ...COMPLETE, token: value };
		expect(valid(loadConfig(settings, {}, { WORKER_1_BUS_TOKEN: "amb_m_example" })).token).toBe(token);
	});

	test("an unset variable deactivates with a warning naming it", () => {
		const found = problems(loadConfig({ ...COMPLETE, token: "${MISSING_BUS_TOKEN}" }, {}, {}));
		expect(found).toEqual(["agent-message-bus.token: environment variable MISSING_BUS_TOKEN is not set"]);
	});

	test("a command value is refused, never run", () => {
		const found = problems(loadConfig({ ...COMPLETE, token: "!print-bus-token" }, {}, {}));
		expect(found).toEqual(['agent-message-bus.token: "!command" values are not supported, use "${ENV_VAR}"']);
	});

	test("the environment is the fallback when no file sets the url or the token", () => {
		const { serverUrl: _url, token: _token, ...rest } = COMPLETE;
		const config = valid(loadConfig(rest, { url: "https://env.example.org", token: "amb_m_from_env" }, {}));
		expect([config.serverUrl, config.token]).toEqual(["https://env.example.org", "amb_m_from_env"]);
	});

	test("a configured token beats the environment", () => {
		expect(valid(loadConfig({ ...COMPLETE, token: "amb_m_from_file" }, { token: "amb_m_from_env" }, {})).token).toBe("amb_m_from_file");
	});

	test("a reference to AGENT_BUS_TOKEN resolves against the captured value", () => {
		expect(valid(loadConfig({ ...COMPLETE, token: "${AGENT_BUS_TOKEN}" }, { token: "amb_m_captured" }, {})).token).toBe("amb_m_captured");
	});

	test("the fallback alone still needs the space and the name", () => {
		expect(problems(loadConfig(undefined, { url: "https://env.example.org", token: "t" }, {}))).toEqual(["agent-message-bus.space: required", "agent-message-bus.name: required"]);
	});

	test("the escapes: $$ and $! are literal, an empty variable leaves the value unresolved", () => {
		expect(resolveConfigValue("$$literal$!", {})).toEqual({ value: "$literal!" });
		expect(resolveConfigValue("Bearer ${T}", { T: "" })).toEqual({ missing: ["T"] });
	});
});
