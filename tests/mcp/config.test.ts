/** The server's config file: identity, the optional delivery command and tool description overrides. */
import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseConfig, readConfig } from "../../extension/mcp/config.ts";
import { useTempDirs } from "../fakes.ts";

const BASE = { url: "https://bus.test//", space: "demo", name: "worker-1", token: "secret-token" };
const DELIVERY = { command: "orca", args: ["send", "--to", "orca_session_id:${SESSION}", "--subject", "{subject}"], stdin: "body" as const };
const ENV = { SESSION: "s-1" };

describe("parseConfig", () => {
	test("a full config is valid; the url loses its trailing slashes", () => {
		expect(parseConfig({ ...BASE, delivery: DELIVERY }, ENV)).toEqual({
			kind: "valid",
			config: { url: "https://bus.test", space: "demo", name: "worker-1", token: "secret-token", delivery: DELIVERY, descriptions: {} },
		});
	});

	test("delivery is optional, and its args default to none", () => {
		expect(parseConfig(BASE, ENV)).toMatchObject({ kind: "valid", config: { delivery: undefined } });
		expect(parseConfig({ ...BASE, delivery: { command: "notify" } }, ENV)).toMatchObject({ kind: "valid", config: { delivery: { command: "notify", args: [] } } });
	});

	test("missing and empty keys are named, values never", () => {
		const result = parseConfig({ url: "", name: 3, token: "secret-token" }, ENV);
		expect(result).toEqual({ kind: "invalid", problems: ["url: a non-empty string is required", "space: a non-empty string is required", "name: a non-empty string is required"] });
		expect(JSON.stringify(result)).not.toContain("secret-token");
	});

	test("unknown keys are refused, at the top and in delivery", () => {
		expect(parseConfig({ ...BASE, extra: 1, delivery: { ...DELIVERY, shell: true } }, ENV)).toEqual({
			kind: "invalid",
			problems: ["extra: unknown key", "delivery.shell: unknown key"],
		});
	});

	test("a malformed delivery is named key by key", () => {
		expect(parseConfig({ ...BASE, delivery: { command: "", args: ["a", 1], stdin: "all" } }, ENV)).toEqual({
			kind: "invalid",
			problems: ["delivery.command: a non-empty string is required", "delivery.args: a list of strings is required", 'delivery.stdin: "body" or "text" is required'],
		});
		expect(parseConfig({ ...BASE, delivery: "orca" }, ENV)).toEqual({ kind: "invalid", problems: ["delivery: an object is required"] });
	});

	test("a chat delivery takes text templates and names", () => {
		const delivery = {
			command: "orca",
			args: ["agent", "send", "orca_session_id:${SESSION}", "{text}"],
			text: { direct: "[✉️ {fromName}]\n{body}", topic: "[💬 {fromName} in {topicName}]\n{body}", notice: "{envelope}" },
			participantNames: { kemal: "Kemal Yildiz" },
			topicNames: { lab: "Labor" },
		};
		expect(parseConfig({ ...BASE, delivery }, ENV)).toMatchObject({ kind: "valid", config: { delivery } });
		expect(parseConfig({ ...BASE, delivery: { command: "orca", stdin: "text", text: delivery.text } }, ENV)).toMatchObject({ kind: "valid", config: { delivery: { stdin: "text" } } });
	});

	test("{text} or stdin text without templates is refused, as are incomplete templates and malformed names", () => {
		expect(parseConfig({ ...BASE, delivery: { command: "orca", args: ["{text}"] } }, ENV)).toEqual({
			kind: "invalid",
			problems: ['delivery.text: required when the delivery uses "{text}" or stdin "text"'],
		});
		expect(parseConfig({ ...BASE, delivery: { command: "orca", stdin: "text", text: { direct: "x", topic: "", room: "y" }, participantNames: { a: 1 }, topicNames: [] } }, ENV)).toEqual({
			kind: "invalid",
			problems: [
				"delivery.text.room: unknown key",
				"delivery.text.topic: a non-empty string is required",
				"delivery.text.notice: a non-empty string is required",
				"delivery.participantNames: an object of non-empty strings is required",
				"delivery.topicNames: an object of non-empty strings is required",
			],
		});
	});

	test("a delivery that names an unset environment variable is refused, naming it", () => {
		expect(parseConfig({ ...BASE, delivery: DELIVERY }, {})).toEqual({ kind: "invalid", problems: ["delivery: environment variable SESSION is not set"] });
	});

	test("tool descriptions can be replaced, for the server's tools only", () => {
		expect(parseConfig({ ...BASE, tools: { bus_send_direct: { description: "Message a colleague." } } }, ENV)).toMatchObject({
			kind: "valid",
			config: { descriptions: { bus_send_direct: "Message a colleague." } },
		});
		expect(parseConfig({ ...BASE, tools: { bus_send_topic: { description: "x" }, bus_inbox_read: { description: "", hidden: true } } }, ENV)).toEqual({
			kind: "invalid",
			problems: ["tools.bus_send_topic: unknown tool", "tools.bus_inbox_read.hidden: unknown key", "tools.bus_inbox_read.description: a non-empty string is required"],
		});
	});

	test("a config that is no object is refused", () => {
		expect(parseConfig([], ENV)).toEqual({ kind: "invalid", problems: ["the config must be a JSON object"] });
	});
});

describe("readConfig", () => {
	const tempDir = useTempDirs();

	test("reads and parses the file", async () => {
		const path = join(await tempDir(), "bus.json");
		await writeFile(path, JSON.stringify(BASE));
		expect(await readConfig(path, ENV)).toMatchObject({ kind: "valid", config: { name: "worker-1" } });
	});

	test("a missing file or one that is no JSON is a problem naming the path", async () => {
		const dir = await tempDir();
		const missing = join(dir, "missing.json");
		expect(await readConfig(missing, ENV)).toMatchObject({ kind: "invalid", problems: [expect.stringContaining(`${missing}: cannot read`)] });
		const broken = join(dir, "broken.json");
		await writeFile(broken, "{nope");
		expect(await readConfig(broken, ENV)).toMatchObject({ kind: "invalid", problems: [expect.stringContaining(`${broken}: not valid JSON`)] });
	});
});
