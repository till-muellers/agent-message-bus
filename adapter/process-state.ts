/**
 * What the adapter keeps for the whole pi process rather than one extension runtime: pi loads extensions without a
 * module cache, so a reload or a new session evaluates this package again, and only a process-wide slot survives.
 * - The fallback variables `AGENT_BUS_URL` and `AGENT_BUS_TOKEN`, read once and removed from `process.env`, so commands
 *   the agent runs do not inherit them (`specs/pi-adapter/analysis.md` §2.2).
 * - When this process first opened its inbox stream, the line `staleTopicMessages: ack-unseen` draws (§4.6).
 */

/** `AGENT_BUS_URL` and `AGENT_BUS_TOKEN` as they were when the process first loaded the adapter. */
export interface BusEnvFallback {
	url?: string;
	token?: string;
}

export interface ProcessState {
	env: BusEnvFallback;
	/** Epoch milliseconds of the first inbox stream this process opened; undefined before it. */
	firstStreamOpenAt?: number;
}

const SLOT = Symbol.for("@till-muellers/agent-message-bus-pi/process-state");

/** Reads the fallback variables and removes them from `env`. */
export function consumeFallback(env: NodeJS.ProcessEnv): BusEnvFallback {
	const fallback: BusEnvFallback = {};
	if (env.AGENT_BUS_URL) fallback.url = env.AGENT_BUS_URL;
	if (env.AGENT_BUS_TOKEN) fallback.token = env.AGENT_BUS_TOKEN;
	delete env.AGENT_BUS_URL;
	delete env.AGENT_BUS_TOKEN;
	return fallback;
}

/** The state of this process, created on the first load from `env`. */
export function processState(env: NodeJS.ProcessEnv = process.env): ProcessState {
	const slots = globalThis as { [SLOT]?: ProcessState };
	slots[SLOT] ??= { env: consumeFallback(env) };
	return slots[SLOT];
}
