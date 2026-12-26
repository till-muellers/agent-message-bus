/**
 * agent-message-bus for opencode: the messaging tools of one space under their bus names, the inbox delivered into the
 * agent's own session (before the next model call while it works, a new run while it is idle), acked once a model
 * request carried it, and a plugin RPC for plugins that build on the bus.
 *
 * Configured by the plugin's options in opencode's config; `AGENT_BUS_URL`/`AGENT_BUS_TOKEN` are the fallback. Without
 * options and variables the plugin stays silent.
 *
 * The bus session starts with the first prompt: no event names the session opencode loads, and clients also create
 * sessions nobody writes in, so only a prompt tells which session is the agent's.
 *
 * This file is wiring only.
 */
import type { Context, Plugin } from "@opencode/plugin/promise/plugin";
import { abortableSleep, type BusSessionDeps, type FetchLike, loadConfig } from "../client/index.ts";
import { createConnection } from "./adapter/connection.ts";
import { messageIdsOf } from "./adapter/messages.ts";
import { processState } from "./adapter/process-state.ts";
import { createReports } from "./adapter/report.ts";

const PLUGIN_ID = "till-muellers.agent-message-bus";

export interface BusPluginOptions {
	fetchFn?: FetchLike;
	sleep?: BusSessionDeps["sleep"];
	/** The environment `$VAR` references and opencode's config folder resolve in; default `process.env`. */
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	/** The longest call of another plugin; default 30 s. */
	callLimitMs?: number;
}

export function createBusPlugin(options: BusPluginOptions = {}): Plugin {
	return { id: PLUGIN_ID, setup: ctx => setup(ctx, options) };
}

async function setup(ctx: Context, options: BusPluginOptions): Promise<(() => void) | undefined> {
	const { env = process.env, fetchFn = fetch, sleep = abortableSleep, now = Date.now, callLimitMs = 30_000 } = options;
	const { fallback, folder } = processState(ctx.location.directory, env);
	const { report, deliver } = createReports(ctx, PLUGIN_ID, folder, env);
	// opencode hands a plugin without options an empty object.
	const loaded = loadConfig(Object.keys(ctx.options).length > 0 ? ctx.options : undefined, fallback, env);
	if (loaded.kind === "invalid") for (const problem of loaded.problems) report(problem, false);
	const config = loaded.kind === "valid" ? loaded.config : undefined;
	const bus = await createConnection({ ctx, config, folder, fetchFn, sleep, now, callLimitMs, report });

	await ctx.session.hook("prompt", async ({ sessionID }) => {
		// A subagent's session has a parent and is never the agent's own.
		if (sessionID !== folder.session && (await ctx.session.get({ sessionID })).parentID) return;
		folder.session = sessionID;
		deliver();
		bus?.start();
		await bus?.prompted();
	});
	if (!bus) return undefined;

	await ctx.session.hook("context", ({ sessionID, messages, system }) => {
		bus.carried(messageIdsOf(messages), sessionID);
		const block = sessionID === folder.session ? bus.block() : undefined;
		if (block !== undefined) system.push({ type: "text", text: block });
	});
	// A summary request carries entries no later request will: what is left of them afterwards has no metadata.
	await ctx.session.hook("compaction", ({ messages }) => bus.carried(messageIdsOf(messages)));

	// Set up again in a running process: the session is known, so the bus connects at once.
	if (folder.session !== undefined) bus.start();
	return bus.stop;
}

export default createBusPlugin();
