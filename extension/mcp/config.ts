/**
 * The server's config file (`--config <path>`): a JSON object with the bus server's `url`, the `space` every tool acts
 * in, the agent's `name` and its `token`, an optional `delivery` command for incoming entries, and optional `tools`
 * whose `description` replaces a tool's own. Unknown keys are refused; problems name the key, never a value.
 */
import { readFile } from "node:fs/promises";
import { trimUrl } from "../pi/lib/bus/credentials.ts";
import { type DeliveryConfig, missingEnv, usesText } from "./delivery-command.ts";
import type { TextTemplates } from "./delivery-text.ts";
import { TOOL_NAMES, type ToolName } from "./tools.ts";

export interface McpConfig {
	url: string;
	space: string;
	name: string;
	/** Memory only: never logged or shown. */
	token: string;
	delivery?: DeliveryConfig;
	descriptions: Partial<Record<ToolName, string>>;
}

export type ConfigResult = { kind: "valid"; config: McpConfig } | { kind: "invalid"; problems: string[] };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
const isTextMap = (value: unknown): value is Record<string, string> => isObject(value) && Object.values(value).every(isText);

/** Records an unknown key of `value` under `path` for each key not in `known`. */
function unknownKeys(value: Json, known: readonly string[], path: string, problems: string[]): void {
	for (const key of Object.keys(value)) if (!known.includes(key)) problems.push(`${path}${key}: unknown key`);
}

/** A required non-empty string, or a problem naming it. */
function text(value: Json, key: string, path: string, problems: string[]): string {
	const found = value[key];
	if (isText(found)) return found;
	problems.push(`${path}${key}: a non-empty string is required`);
	return "";
}

const TEMPLATE_KINDS = ["direct", "topic", "notice"] as const;

function parseTemplates(raw: unknown, problems: string[]): TextTemplates | undefined {
	if (raw === undefined) return undefined;
	if (!isObject(raw)) {
		problems.push("delivery.text: an object is required");
		return undefined;
	}
	unknownKeys(raw, TEMPLATE_KINDS, "delivery.text.", problems);
	const [direct, topic, notice] = TEMPLATE_KINDS.map(kind => text(raw, kind, "delivery.text.", problems));
	return { direct, topic, notice };
}

/** A map of bus names to the names they go by, or a problem naming its key. */
function parseNames(raw: unknown, key: string, problems: string[]): Record<string, string> | undefined {
	if (raw === undefined) return undefined;
	if (!isTextMap(raw)) {
		problems.push(`delivery.${key}: an object of non-empty strings is required`);
		return undefined;
	}
	return raw;
}

function parseDelivery(raw: unknown, env: NodeJS.ProcessEnv, problems: string[]): DeliveryConfig | undefined {
	if (raw === undefined) return undefined;
	if (!isObject(raw)) {
		problems.push("delivery: an object is required");
		return undefined;
	}
	const before = problems.length;
	unknownKeys(raw, ["command", "args", "stdin", "text", "participantNames", "topicNames"], "delivery.", problems);
	const command = text(raw, "command", "delivery.", problems);
	const args = raw.args ?? [];
	if (!isTextList(args)) problems.push("delivery.args: a list of strings is required");
	const stdin = raw.stdin;
	if (stdin !== undefined && stdin !== "body" && stdin !== "text") problems.push('delivery.stdin: "body" or "text" is required');
	const templates = parseTemplates(raw.text, problems);
	const participantNames = parseNames(raw.participantNames, "participantNames", problems);
	const topicNames = parseNames(raw.topicNames, "topicNames", problems);
	if (problems.length > before || !isTextList(args)) return undefined;
	const delivery: DeliveryConfig = {
		command,
		args,
		...(stdin === "body" || stdin === "text" ? { stdin } : {}),
		...(templates ? { text: templates } : {}),
		...(participantNames ? { participantNames } : {}),
		...(topicNames ? { topicNames } : {}),
	};
	if (usesText(delivery) && !templates) problems.push('delivery.text: required when the delivery uses "{text}" or stdin "text"');
	for (const name of missingEnv(delivery, env)) problems.push(`delivery: environment variable ${name} is not set`);
	return delivery;
}

const isToolName = (name: string): name is ToolName => TOOL_NAMES.some(tool => tool === name);

function parseTools(raw: unknown, problems: string[]): Partial<Record<ToolName, string>> {
	const descriptions: Partial<Record<ToolName, string>> = {};
	if (raw === undefined) return descriptions;
	if (!isObject(raw)) {
		problems.push("tools: an object is required");
		return descriptions;
	}
	for (const [name, entry] of Object.entries(raw)) {
		if (!isToolName(name)) problems.push(`tools.${name}: unknown tool`);
		else if (!isObject(entry)) problems.push(`tools.${name}: an object is required`);
		else {
			unknownKeys(entry, ["description"], `tools.${name}.`, problems);
			descriptions[name] = text(entry, "description", `tools.${name}.`, problems);
		}
	}
	return descriptions;
}

/** The config from the parsed file; `env` resolves the delivery's `${NAME}` references. */
export function parseConfig(raw: unknown, env: NodeJS.ProcessEnv): ConfigResult {
	if (!isObject(raw)) return { kind: "invalid", problems: ["the config must be a JSON object"] };
	const problems: string[] = [];
	unknownKeys(raw, ["url", "space", "name", "token", "delivery", "tools"], "", problems);
	const url = text(raw, "url", "", problems);
	const space = text(raw, "space", "", problems);
	const name = text(raw, "name", "", problems);
	const token = text(raw, "token", "", problems);
	const delivery = parseDelivery(raw.delivery, env, problems);
	const descriptions = parseTools(raw.tools, problems);
	if (problems.length > 0) return { kind: "invalid", problems };
	return { kind: "valid", config: { url: trimUrl(url), space, name, token, delivery, descriptions } };
}

/** Reads and parses the config file; an unreadable file or one that is no JSON is a problem naming the path. */
export async function readConfig(path: string, env: NodeJS.ProcessEnv): Promise<ConfigResult> {
	let source: string;
	try {
		source = await readFile(path, "utf8");
	} catch (error) {
		return { kind: "invalid", problems: [`${path}: cannot read: ${error instanceof Error ? error.message : String(error)}`] };
	}
	try {
		return parseConfig(JSON.parse(source), env);
	} catch (error) {
		return { kind: "invalid", problems: [`${path}: not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
	}
}
