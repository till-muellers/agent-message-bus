/**
 * What outlives a reload: opencode sets its plugins up again in the same process when a watched config file changes, so
 * only a process-wide slot survives. One opencode process can serve several folders, each with an agent of its own.
 */
import { type BusEnvFallback, consumeFallback, type ProcessState } from "../../client/index.ts";

export interface FolderState extends ProcessState {
	/** The agent's own session: the root session of the latest user prompt. */
	session?: string;
	/** Every problem reported so far, and whether no session needs to be told any more. */
	reports: Map<string, { told: boolean }>;
}

interface Slot {
	/** The fallback variables, read once and removed from the environment. */
	env: BusEnvFallback;
	folders: Map<string, FolderState>;
}

const SLOT = Symbol.for("till-muellers.agent-message-bus-opencode");

/** The state of this process for one folder, created on the first load. */
export function processState(directory: string, env: NodeJS.ProcessEnv): { fallback: BusEnvFallback; folder: FolderState } {
	const slots = globalThis as { [SLOT]?: Slot };
	slots[SLOT] ??= { env: consumeFallback(env), folders: new Map() };
	const { env: fallback, folders } = slots[SLOT];
	const folder = folders.get(directory) ?? { reports: new Map() };
	folders.set(directory, folder);
	return { fallback, folder };
}
