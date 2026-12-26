/**
 * What the adapter keeps for the whole pi process rather than one extension runtime: pi loads extensions without a
 * module cache, so a reload or a new session evaluates this package again, and only a process-wide slot survives.
 */
import { type BusEnvFallback, consumeFallback, type ProcessState } from "../../client/index.ts";

export interface PiProcessState extends ProcessState {
	/** The fallback variables, read once and removed from `process.env`. */
	env: BusEnvFallback;
}

const SLOT = Symbol.for("@till-muellers/agent-message-bus-pi/process-state");

/** The state of this process, created on the first load from `env`. */
export function processState(env: NodeJS.ProcessEnv = process.env): PiProcessState {
	const slots = globalThis as { [SLOT]?: PiProcessState };
	slots[SLOT] ??= { env: consumeFallback(env) };
	return slots[SLOT];
}
