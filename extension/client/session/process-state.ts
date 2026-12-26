/**
 * What a session keeps for the whole process. A harness may load its plugins again in the same process (a reload, a new
 * session), so the host stores this where that survives, such as a slot on `globalThis`.
 */

export interface ProcessState {
	/** Epoch milliseconds of the first inbox stream this process opened, the line `staleTopicMessages: ack-unseen` draws; undefined before it. */
	firstStreamOpenAt?: number;
}

/** `AGENT_BUS_URL` and `AGENT_BUS_TOKEN` as they were when the process first loaded the host. */
export interface BusEnvFallback {
	url?: string;
	token?: string;
}

/** Reads the fallback variables and removes them from `env`, so commands the agent runs do not inherit them. */
export function consumeFallback(env: NodeJS.ProcessEnv): BusEnvFallback {
	const fallback: BusEnvFallback = {};
	if (env.AGENT_BUS_URL) fallback.url = env.AGENT_BUS_URL;
	if (env.AGENT_BUS_TOKEN) fallback.token = env.AGENT_BUS_TOKEN;
	delete env.AGENT_BUS_URL;
	delete env.AGENT_BUS_TOKEN;
	return fallback;
}
