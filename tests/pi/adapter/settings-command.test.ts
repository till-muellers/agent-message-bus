/** `/agent-message-bus`: parsing and the read-modify-write of the own key (`specs/pi-adapter/pi-config.feature` rule 4). */
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCommand, projectProblem, writeOwnSetting } from "../../../extension/pi/adapter/settings-command.ts";
import { useTempDirs } from "../../fakes.ts";

const tempDir = useTempDirs();

describe("parseCommand", () => {
	test("show, reload and set with a JSON or text value", () => {
		expect(parseCommand("")).toEqual({ verb: "show" });
		expect(parseCommand(" reload ")).toEqual({ verb: "reload" });
		expect(parseCommand("set replyHints false")).toEqual({ verb: "set", key: "replyHints", value: false, project: false });
		expect(parseCommand('set tools ["bus_send_direct", "bus_wait"]')).toEqual({ verb: "set", key: "tools", value: ["bus_send_direct", "bus_wait"], project: false });
		expect(parseCommand("set space other --project")).toEqual({ verb: "set", key: "space", value: "other", project: true });
		expect(parseCommand("set token ${WORKER_1_BUS_TOKEN}")).toEqual({ verb: "set", key: "token", value: "${WORKER_1_BUS_TOKEN}", project: false });
	});

	test("anything else is a usage error", () => {
		expect(parseCommand("set space")).toEqual({ verb: "usage" });
		expect(parseCommand("delete space")).toEqual({ verb: "usage" });
	});
});

describe("writeOwnSetting", () => {
	test("only the own key changes; every other key of the file is kept", async () => {
		const path = join(await tempDir(), "settings.json");
		writeFileSync(path, `\uFEFF${JSON.stringify({ theme: "dark", other: { x: 1 }, "agent-message-bus": { space: "demo", replyHints: true } })}`);
		expect(writeOwnSetting(path, "replyHints", false)).toBeUndefined();
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ theme: "dark", other: { x: 1 }, "agent-message-bus": { space: "demo", replyHints: false } });
	});

	test("a missing file is created", async () => {
		const path = join(await tempDir(), ".pi", "settings.json");
		expect(writeOwnSetting(path, "space", "other")).toBeUndefined();
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ "agent-message-bus": { space: "other" } });
	});

	test("an invalid value is reported by its path and not written", async () => {
		const path = join(await tempDir(), "settings.json");
		writeFileSync(path, JSON.stringify({ "agent-message-bus": { space: "demo" } }));
		expect(writeOwnSetting(path, "exposure", "everywhere")).toStartWith("agent-message-bus.exposure:");
		expect(writeOwnSetting(path, "spcae", "x")).toBe("agent-message-bus.spcae: unknown key");
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ "agent-message-bus": { space: "demo" } });
	});
});

describe("projectProblem", () => {
	test("a project file takes a token only as an environment reference", () => {
		expect(projectProblem("token", "amb_m_literal")).toBe("agent-message-bus.token: a project file holds only a reference ($NAME or ${NAME}), never a token");
		expect(projectProblem("token", "pre-${WORKER_1_BUS_TOKEN}")).toBeDefined();
		expect(projectProblem("token", "${WORKER_1_BUS_TOKEN}")).toBeUndefined();
		expect(projectProblem("token", "$WORKER_1_BUS_TOKEN")).toBeUndefined();
		expect(projectProblem("space", "other")).toBeUndefined();
	});
});

describe("writeOwnSetting on a broken file", () => {
	test("a settings.json that is no JSON is reported and left as it is", async () => {
		const path = join(await tempDir(), "settings.json");
		writeFileSync(path, "{ not json");
		expect(writeOwnSetting(path, "space", "demo")).toStartWith(`${path} is not valid JSON:`);
		expect(readFileSync(path, "utf8")).toBe("{ not json");
	});
});

