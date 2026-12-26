/** Which sessions are in a run, from opencode's events since the plugin was set up. */
import type { Context } from "@opencode/plugin/promise/plugin";

const STARTED = "session.execution.started";

export interface Runs {
	has(sessionID: string): boolean;
}

/** `lost` hears why the events ended, should they. */
export function followRuns(ctx: Context, lost: (error: unknown) => void): Runs {
	const running = new Set<string>();
	const events = ctx.event.subscribe({ types: [STARTED, "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"] });
	(async () => {
		for await (const { type, data } of events) {
			if (type === STARTED) running.add(data.sessionID);
			else running.delete(data.sessionID);
		}
	})().catch(lost);
	return running;
}
