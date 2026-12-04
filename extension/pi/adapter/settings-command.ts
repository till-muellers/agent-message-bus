/**
 * `/agent-message-bus` (`specs/pi-adapter/analysis.md` §2.3): shows the effective settings, writes one value of the
 * extension's own key, and reloads pi, also in RPC mode where `/reload` reaches the model instead of pi.
 *
 *   /agent-message-bus                              the settings and the connection state; the token only as <set>/<unset>
 *   /agent-message-bus set <key> <value> [--project] read-modify-write of this key only, validated, then reload
 *   /agent-message-bus reload                       reload after a hand edit
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { EXTENSION_NAME, schemaProblems, validateSettings } from "./config.ts";

export type SettingsCommand = { verb: "show" } | { verb: "reload" } | { verb: "set"; key: string; value: unknown; project: boolean } | { verb: "usage" };

export const USAGE = `Usage: /${EXTENSION_NAME} [reload | set <key> <value> [--project]]`;

/** A value as JSON when it parses, else as text. */
function parseValue(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** The command's arguments; a value may contain spaces (a JSON array). */
export function parseCommand(args: string): SettingsCommand {
	const words = args.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return { verb: "show" };
	if (words.length === 1 && words[0] === "reload") return { verb: "reload" };
	if (words[0] !== "set") return { verb: "usage" };
	const project = words.at(-1) === "--project";
	const [, key, ...rest] = project ? words.slice(0, -1) : words;
	if (!key || rest.length === 0) return { verb: "usage" };
	return { verb: "set", key, value: parseValue(rest.join(" ")), project };
}

/**
 * Read-modify-write of this extension's key in one settings file; every other key stays as it is. Returns the problem
 * that kept the file unchanged, or undefined once written.
 */
export function writeOwnSetting(path: string, key: string, value: unknown): string | undefined {
	const text = existsSync(path) ? readFileSync(path, "utf-8").replace(/^\uFEFF/, "") : "{}";
	let settings: Record<string, unknown>;
	try {
		settings = JSON.parse(text) as Record<string, unknown>;
	} catch (error) {
		return `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
	}
	const own = { ...(settings[EXTENSION_NAME] as Record<string, unknown> | undefined), [key]: value };
	if (!validateSettings.Check(own)) return schemaProblems(own).join("; ");
	settings[EXTENSION_NAME] = own;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
	return undefined;
}

/** A whole environment reference: `$NAME` or `${NAME}`. */
const REFERENCE = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/;

/** Why a value must not go into a project file, which is usually committed: a token there is only a reference. */
export function projectProblem(key: string, value: unknown): string | undefined {
	if (key !== "token" || (typeof value === "string" && REFERENCE.test(value))) return undefined;
	return `${EXTENSION_NAME}.token: a project file holds only a reference ($NAME or \${NAME}), never a token`;
}

/** Registers the command; `describe` is the text the bare command shows. */
export function registerSettingsCommand(pi: ExtensionAPI, describe: () => string): void {
	pi.registerCommand(EXTENSION_NAME, {
		description: `Show the ${EXTENSION_NAME} settings, set one (set <key> <value> [--project]) or reload`,
		handler: async (args, ctx) => {
			const command = parseCommand(args);
			if (command.verb === "show") return ctx.ui.notify(describe(), "info");
			if (command.verb === "usage") return ctx.ui.notify(USAGE, "error");
			if (command.verb === "set") {
				if (command.project && !ctx.isProjectTrusted()) {
					return ctx.ui.notify(`${EXTENSION_NAME}: the project is not trusted; its settings are not written`, "error");
				}
				const refused = command.project ? projectProblem(command.key, command.value) : undefined;
				if (refused) return ctx.ui.notify(refused, "error");
				// getAgentDir() in the handler: --agent-dir takes effect only after the modules have loaded.
				const path = command.project ? join(ctx.cwd, CONFIG_DIR_NAME, "settings.json") : join(getAgentDir(), "settings.json");
				const problem = writeOwnSetting(path, command.key, command.value);
				if (problem) return ctx.ui.notify(problem, "error");
			}
			// pi re-reads settings.json and fires session_start again; this handler's runtime is gone after it.
			await ctx.reload();
			return;
		},
	});
}
