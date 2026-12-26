/**
 * Reports a problem, because opencode gives a plugin no notice channel to the client: a line in
 * `<config dir>/logs/<plugin id>.log`, and for a problem somebody has to fix a message in the agent's own session that
 * asks it to tell its owner. The message waits for the next run and never starts one. The same text is reported once
 * per process.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { FolderState } from "./process-state.ts";

/** A `passing` problem, such as a lost connection, needs nobody: it goes to the log only. */
export type Report = (message: string, passing: boolean) => void;

export interface Reports {
	report: Report;
	/** Tells the own session what was reported before there was one. */
	deliver(): void;
}

export function createReports(ctx: Context, pluginId: string, state: FolderState, env: NodeJS.ProcessEnv): Reports {
	/** Nobody can act on a report that fails, so it goes to opencode's own error output. */
	const unreported = (message: string, error: unknown): void => console.error(`${pluginId}: ${message}`, error);

	function deliver(): void {
		const sessionID = state.session;
		if (sessionID === undefined) return;
		for (const [message, report] of state.reports) {
			if (report.told) continue;
			report.told = true;
			const text = `The opencode plugin ${pluginId} reports a problem: ${message}\n\nThis comes from your own setup, not from a person. Tell your owner about it.`;
			ctx.session.synthetic({ sessionID, text, description: `${pluginId}: ${message}`, resume: false }).catch(error => unreported(message, error));
		}
	}

	return {
		deliver,
		report(message, passing) {
			if (state.reports.has(message)) return;
			state.reports.set(message, { told: passing });
			try {
				log(configDir(env), pluginId, message);
			} catch (error) {
				unreported(message, error);
			}
			deliver();
		},
	};
}

function log(configDir: string, pluginId: string, message: string): void {
	const folder = join(configDir, "logs");
	mkdirSync(folder, { recursive: true });
	appendFileSync(join(folder, `${pluginId}.log`), `${new Date().toISOString()} ${message}\n`);
}

/** The folder opencode reads its global config from. */
function configDir(env: NodeJS.ProcessEnv): string {
	return env.OPENCODE_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
}
