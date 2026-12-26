/** pi merges the settings files itself; what `pi.getSettings()` returns is the bus settings a trusted project overrides key by key. */
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { type ConfigResult, loadConfig } from "../../extension/client/index.ts";
import { useTempDirs } from "../fakes.ts";

const tempDir = useTempDirs();

/** pi's merged settings of a user and a project file: the same merge and trust rules as `pi.getSettings()`. */
async function settingsFor(user: object, project: object, projectTrusted: boolean): Promise<Record<string, unknown>> {
	const root = await tempDir();
	const agentDir = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify(user));
	writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify(project));
	return { ...SettingsManager.create(cwd, agentDir, { projectTrusted }).getSettings() };
}

const COMPLETE = { serverUrl: "https://bus.example.org/", space: "demo", name: "worker-1", token: "amb_m_example" };

function valid(result: ConfigResult) {
	if (result.kind !== "valid") throw new Error(`expected a valid configuration, got ${JSON.stringify(result)}`);
	return result.config;
}

describe("pi layers the files; a trusted project overrides the user key by key", () => {
	test("a project value wins, the other values stay", async () => {
		const settings = await settingsFor({ "agent-message-bus": { ...COMPLETE, replyHints: true } }, { "agent-message-bus": { space: "project-space" } }, true);
		const config = valid(loadConfig(settings["agent-message-bus"], {}, {}));
		expect(config.space).toBe("project-space");
		expect(config.replyHints).toBe(true);
	});

	test("a project array replaces the user's array", async () => {
		const settings = await settingsFor({ "agent-message-bus": { ...COMPLETE, tools: ["bus_send_direct", "bus_wait"] } }, { "agent-message-bus": { tools: ["bus_wait"] } }, true);
		expect(valid(loadConfig(settings["agent-message-bus"], {}, {})).tools).toEqual(["bus_wait"]);
	});

	test("an untrusted project is left out", async () => {
		const settings = await settingsFor({ "agent-message-bus": COMPLETE }, { "agent-message-bus": { serverUrl: "https://elsewhere.example.org" } }, false);
		expect(valid(loadConfig(settings["agent-message-bus"], {}, {})).serverUrl).toBe("https://bus.example.org");
	});
});
