/**
 * The adapter's settings (`specs/pi-adapter/analysis.md` §2, harness cookbook `recipes/pi/plugin-config.md`): one key,
 * `agent-message-bus`, in pi's own `settings.json`, read from `pi.getSettings()`, which already merged project over user
 * and left an untrusted project out. A pure function of the settings and the environment, so tests feed it pi's own
 * `SettingsManager`.
 */
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import { trimUrl } from "../../client/bus/credentials.ts";
import { LEDGER_TOOLS, type LedgerTool } from "./ledger.ts";
import type { BusEnvFallback } from "./process-state.ts";

export const EXTENSION_NAME = "agent-message-bus";

export const SettingsSchema = Type.Object(
	{
		serverUrl: Type.Optional(Type.String({ minLength: 1 })),
		space: Type.Optional(Type.String({ minLength: 1 })),
		name: Type.Optional(Type.String({ minLength: 1 })),
		token: Type.Optional(Type.String({ minLength: 1 })),
		tools: Type.Optional(Type.Array(Type.Enum(LEDGER_TOOLS), { uniqueItems: true })),
		exposure: Type.Optional(Type.Enum(["direct", "deferred"])),
		guide: Type.Optional(Type.Enum(["server", "off"])),
		replyHints: Type.Optional(Type.Boolean()),
		staleTopicMessages: Type.Optional(Type.Enum(["deliver", "ack-unseen"])),
	},
	{ additionalProperties: false },
);
export type BusSettings = Static<typeof SettingsSchema>;
export const validateSettings = Compile(SettingsSchema);

/** The effective configuration of an active adapter. */
export interface BusConfig {
	serverUrl: string;
	space: string;
	name: string;
	/** The resolved token: memory only, never shown, logged or published. */
	token: string;
	tools: LedgerTool[];
	exposure: "direct" | "deferred";
	guide: "server" | "off";
	replyHints: boolean;
	staleTopicMessages: "deliver" | "ack-unseen";
}

/** No key and no fallback (silent), a key with problems (one warning each), or a configuration to start with. */
export type ConfigResult = { kind: "absent" } | { kind: "invalid"; problems: string[] } | { kind: "valid"; config: BusConfig };

/** The schema's verdict on a value of the key: one `agent-message-bus.<path>: <message>` per problem, never a value. */
export function schemaProblems(raw: unknown): string[] {
	const problems: string[] = [];
	for (const error of validateSettings.Errors(raw)) {
		// An unknown key yields two errors: "schema is false" at its path, which names it, and one at the object.
		if (error.keyword === "additionalProperties") continue;
		const message = error.keyword === "boolean" ? "unknown key" : error.message;
		problems.push(`${EXTENSION_NAME}${error.instancePath.replaceAll("/", ".")}: ${message}`);
	}
	return problems;
}

/**
 * pi's config-value syntax (`dist/core/resolve-config-value.js`, not exported in pi 1.7.0) without `!command`:
 * `$NAME` and `${NAME}` interpolate, `$$` and `$!` escape, anything else is literal. Returns the value, or the names of
 * the variables that are unset or empty, which leave the whole value unresolved as in pi.
 */
export function resolveConfigValue(value: string, env: NodeJS.ProcessEnv): { value: string } | { missing: string[] } {
	const missing: string[] = [];
	const resolved = value.replace(
		/\$(?:([$!])|\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g,
		(_match, escaped: string | undefined, braced: string | undefined, bare: string | undefined) => {
			if (escaped) return escaped;
			const name = braced ?? bare ?? "";
			const envValue = env[name];
			if (!envValue) missing.push(name);
			return envValue ?? "";
		},
	);
	return missing.length > 0 ? { missing } : { value: resolved };
}

/** The token from its configured form; problems name the variables, never the value. */
function resolveToken(value: string, env: NodeJS.ProcessEnv, problems: string[]): string | undefined {
	if (value.startsWith("!")) {
		problems.push(`${EXTENSION_NAME}.token: "!command" values are not supported, use "\${ENV_VAR}"`);
		return undefined;
	}
	const resolved = resolveConfigValue(value, env);
	if ("value" in resolved) return resolved.value;
	for (const name of resolved.missing) problems.push(`${EXTENSION_NAME}.token: environment variable ${name} is not set`);
	return undefined;
}

/** A required key, or a problem naming it and its fallback variable. */
function required(value: string | undefined, key: string, problems: string[], fallback?: string): string {
	if (value === undefined) problems.push(`${EXTENSION_NAME}.${key}: required${fallback ? ` (or ${fallback})` : ""}`);
	return value ?? "";
}

/** The configuration from a key that passed the schema; the fallback fills `serverUrl` and `token` when the key does not. */
function configOf(values: BusSettings, fallback: BusEnvFallback, env: NodeJS.ProcessEnv): ConfigResult {
	const problems: string[] = [];
	const serverUrl = required(values.serverUrl ?? fallback.url, "serverUrl", problems, "AGENT_BUS_URL");
	const space = required(values.space, "space", problems);
	const name = required(values.name, "name", problems);
	// A configured token is resolved; the fallback variable's value is used as it is.
	const token = values.token === undefined ? fallback.token : resolveToken(values.token, env, problems);
	if (values.token === undefined) required(token, "token", problems, "AGENT_BUS_TOKEN");
	if (problems.length > 0 || token === undefined) return { kind: "invalid", problems };
	return {
		kind: "valid",
		config: {
			serverUrl: trimUrl(serverUrl),
			space,
			name,
			token,
			tools: values.tools ?? LEDGER_TOOLS,
			exposure: values.exposure ?? "direct",
			guide: values.guide ?? "server",
			replyHints: values.replyHints ?? true,
			staleTopicMessages: values.staleTopicMessages ?? "deliver",
		},
	};
}

/**
 * The configuration from pi's merged settings. `fallback` holds `AGENT_BUS_URL`/`AGENT_BUS_TOKEN` as captured at load;
 * `env` resolves `$VAR` references, the captured variables included.
 */
export function loadConfig(settings: object, fallback: BusEnvFallback, env: NodeJS.ProcessEnv): ConfigResult {
	const raw: unknown = (settings as Record<string, unknown>)[EXTENSION_NAME];
	if (raw === undefined && fallback.url === undefined && fallback.token === undefined) return { kind: "absent" };
	const values = raw ?? {};
	if (!validateSettings.Check(values)) return { kind: "invalid", problems: schemaProblems(values) };
	return configOf(values, fallback, { ...env, AGENT_BUS_URL: fallback.url, AGENT_BUS_TOKEN: fallback.token });
}
