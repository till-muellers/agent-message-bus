/** The `agent-message-bus` settings key, read the way pi merges it (`specs/pi-adapter/pi-config.feature` rules 1-3). */
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { type ConfigResult, loadConfig, resolveConfigValue } from "../../../extension/pi/adapter/config.ts";
import { useTempDirs } from "../../fakes.ts";

const tempDir = useTempDirs();

/** pi's merged settings of a user and a project file: the same merge and trust rules as `pi.getSettings()`. */
async function settingsFor(user: object, project: object, projectTrusted: boolean): Promise<object> {
	const root = await tempDir();
	const agentDir = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify(user));
	writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify(project));
	return SettingsManager.create(cwd, agentDir, { projectTrusted }).getSettings();
}

const COMPLETE = { serverUrl: "https://bus.example.org/", space: "demo", name: "worker-1", token: "amb_m_example" };

function valid(result: ConfigResult) {
	if (result.kind !== "valid") throw new Error(`expected a valid configuration, got ${JSON.stringify(result)}`);
	return result.config;
}

function problems(result: ConfigResult): string[] {
	return result.kind === "invalid" ? result.problems : [];
}

describe("the agent directory's settings.json names the identity", () => {
	test("a complete key gives the configuration with the defaults", () => {
		expect(valid(loadConfig({ "agent-message-bus": COMPLETE, theme: "dark" }, {}, {}))).toEqual({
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
		expect(loadConfig({ theme: "dark" }, {}, {})).toEqual({ kind: "absent" });
	});

	test.each([
		[{ ...COMPLETE, space: undefined }, "agent-message-bus.space"],
		[{ ...COMPLETE, spcae: "demo" }, "agent-message-bus.spcae"],
		[{ ...COMPLETE, exposure: "everywhere" }, "agent-message-bus.exposure"],
		[{ ...COMPLETE, tools: "bus_wait" }, "agent-message-bus.tools"],
	])("an invalid key %# deactivates with a warning naming %s and no value", (key, path) => {
		const found = problems(loadConfig({ "agent-message-bus": key }, {}, {}));
		expect(found.some(problem => problem.startsWith(`${path}:`))).toBe(true);
		for (const value of ["amb_m_example", "bus.example.org", "worker-1", "everywhere"]) expect(found.join("\n")).not.toContain(value);
	});
});

describe("pi layers the files; a trusted project overrides the user key by key", () => {
	test("a project value wins, the other values stay", async () => {
		const settings = await settingsFor({ "agent-message-bus": { ...COMPLETE, replyHints: true } }, { "agent-message-bus": { space: "project-space" } }, true);
		const config = valid(loadConfig(settings, {}, {}));
		expect(config.space).toBe("project-space");
		expect(config.replyHints).toBe(true);
	});

	test("a project array replaces the user's array", async () => {
		const settings = await settingsFor({ "agent-message-bus": { ...COMPLETE, tools: ["bus_send_direct", "bus_wait"] } }, { "agent-message-bus": { tools: ["bus_wait"] } }, true);
		expect(valid(loadConfig(settings, {}, {})).tools).toEqual(["bus_wait"]);
	});

	test("an untrusted project is left out", async () => {
		const settings = await settingsFor({ "agent-message-bus": COMPLETE }, { "agent-message-bus": { serverUrl: "https://elsewhere.example.org" } }, false);
		expect(valid(loadConfig(settings, {}, {})).serverUrl).toBe("https://bus.example.org");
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
		const settings = { "agent-message-bus": { ...COMPLETE, token: value } };
		expect(valid(loadConfig(settings, {}, { WORKER_1_BUS_TOKEN: "amb_m_example" })).token).toBe(token);
	});

	test("an unset variable deactivates with a warning naming it", () => {
		const found = problems(loadConfig({ "agent-message-bus": { ...COMPLETE, token: "${MISSING_BUS_TOKEN}" } }, {}, {}));
		expect(found).toEqual(["agent-message-bus.token: environment variable MISSING_BUS_TOKEN is not set"]);
	});

	test("a command value is refused, never run", () => {
		const found = problems(loadConfig({ "agent-message-bus": { ...COMPLETE, token: "!print-bus-token" } }, {}, {}));
		expect(found).toEqual(['agent-message-bus.token: "!command" values are not supported, use "${ENV_VAR}"']);
	});

	test("the environment is the fallback when no file sets the url or the token", () => {
		const { serverUrl: _url, token: _token, ...rest } = COMPLETE;
		const config = valid(loadConfig({ "agent-message-bus": rest }, { url: "https://env.example.org", token: "amb_m_from_env" }, {}));
		expect([config.serverUrl, config.token]).toEqual(["https://env.example.org", "amb_m_from_env"]);
	});

	test("a configured token beats the environment", () => {
		expect(valid(loadConfig({ "agent-message-bus": { ...COMPLETE, token: "amb_m_from_file" } }, { token: "amb_m_from_env" }, {})).token).toBe("amb_m_from_file");
	});

	test("a reference to AGENT_BUS_TOKEN resolves against the captured value", () => {
		expect(valid(loadConfig({ "agent-message-bus": { ...COMPLETE, token: "${AGENT_BUS_TOKEN}" } }, { token: "amb_m_captured" }, {})).token).toBe("amb_m_captured");
	});

	test("the fallback alone still needs the space and the name", () => {
		expect(problems(loadConfig({}, { url: "https://env.example.org", token: "t" }, {}))).toEqual(["agent-message-bus.space: required", "agent-message-bus.name: required"]);
	});

	test("pi's escapes: $$ and $! are literal, an empty variable leaves the value unresolved", () => {
		expect(resolveConfigValue("$$literal$!", {})).toEqual({ value: "$literal!" });
		expect(resolveConfigValue("Bearer ${T}", { T: "" })).toEqual({ missing: ["T"] });
	});
});
