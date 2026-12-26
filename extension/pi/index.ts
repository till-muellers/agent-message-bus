/**
 * agent-message-bus for pi: the messaging tools of one space under their bus names, the inbox delivered into the
 * running session (steered while busy, a new run while idle), acked once a model request carried it, and `pi.events`
 * channels for companion extensions.
 *
 * Configured like any pi extension: the key `agent-message-bus` in pi's `settings.json` (user `<agent-dir>/`, trusted
 * project `.pi/`), read in every `session_start`; `AGENT_BUS_URL`/`AGENT_BUS_TOKEN` are the fallback. Without the key and
 * the variables the extension stays silent. `/agent-message-bus` shows, sets and reloads the settings. A run without
 * tools (`--no-tools`) stays off the bus: it could answer no entry, and its stream would take the identity's one inbox
 * from the session that can.
 *
 * This file is wiring only.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	abortableSleep,
	announceInstance,
	answerCalls,
	BusError,
	type BusSession,
	type BusSessionDeps,
	type ConfigResult,
	createBusSession,
	createClient,
	createContextHandler,
	EXTENSION_NAME,
	type FetchLike,
	loadConfig,
} from "../client/index.ts";
import { describeSettings } from "./adapter/describe.ts";
import { createPiHost } from "./adapter/host.ts";
import { type PiProcessState, processState } from "./adapter/process-state.ts";
import { registerSettingsCommand } from "./adapter/settings-command.ts";

export interface BusExtensionOptions {
	fetchFn?: FetchLike;
	sleep?: BusSessionDeps["sleep"];
	/** The process-wide state; the real one lives on `globalThis` and survives reloads. */
	state?: PiProcessState;
	/** The environment `$VAR` references resolve in; default `process.env`. */
	env?: NodeJS.ProcessEnv;
	now?: () => number;
}

/** Reports a problem as pi reports its own: a warning in tui and rpc, stderr without a UI. */
function reporter(ctx: ExtensionContext): (message: string) => void {
	return message => {
		const text = message.startsWith(`${EXTENSION_NAME}.`) ? message : `${EXTENSION_NAME}: ${message}`;
		if (ctx.hasUI) ctx.ui.notify(text, "warning");
		else console.error(text);
	};
}

export function createBusExtension(options: BusExtensionOptions = {}): (pi: ExtensionAPI) => void {
	return pi => {
		// An installed package and a working-tree copy can both load into one session: only the first one runs.
		if (announceInstance(pi.events).deferred()) return;
		const env = options.env ?? process.env;
		const state = options.state ?? processState(env);
		const fetchFn = options.fetchFn ?? fetch;
		const client = createClient(fetchFn);
		let loaded: ConfigResult = { kind: "absent" };
		let session: BusSession | undefined;
		let toolless = false;

		// Read in session_start, never in the factory: pi.getSettings() throws while extensions load.
		pi.on("session_start", (_event, ctx) => {
			const report = reporter(ctx);
			loaded = loadConfig((pi.getSettings() as Record<string, unknown>)[EXTENSION_NAME], state.env, env);
			if (loaded.kind === "invalid") for (const problem of loaded.problems) report(problem);
			if (loaded.kind !== "valid") return;
			// pi configures no tool at all, built-in or extension, only in a run started with `--no-tools`, such as
			// Orca's nightly tidy-up of a bot.
			toolless = pi.getAllTools().length === 0;
			if (toolless) return;
			const { config } = loaded;
			const host = createPiHost(pi, ctx, config, report);
			session = createBusSession({ config, client, fetchFn, sleep: options.sleep ?? abortableSleep, state, now: options.now ?? Date.now, host });
		});
		// Every model request acks the entries it carried; the context block goes first.
		pi.on("context", createContextHandler({ consume: ids => session?.consume(ids), block: () => session?.block() }));
		pi.on("session_shutdown", () => session?.stop());
		answerCalls(pi.events, async (tool, args) => {
			if (!session) throw new BusError("unavailable", "the bus extension is not active");
			return session.call(tool, args);
		});
		registerSettingsCommand(pi, () => describeSettings(loaded, session?.status() ?? (toolless ? "inactive, this run has no tools (--no-tools)" : undefined)));
	};
}

export default createBusExtension();
