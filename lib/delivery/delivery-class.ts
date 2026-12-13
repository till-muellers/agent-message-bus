/**
 * What the server's delivery class and the session's phase mean before a host turns them into its own delivery
 * mechanism (`docs/design/arch/client.md` §3.2). Each adapter keeps its mechanism table: the host-neutral modules
 * hand an entry over with its class and the phase, never with a mechanism.
 */
import type { DeliveryClass } from "../bus/entry.ts";

/** What the session is doing: interactive sessions may steer and start turns, one-shot sessions may not. */
export type SessionPhase = "interactive-busy" | "interactive-idle" | "oneshot-busy" | "oneshot-idle";

/** The phase of a session: tui and rpc are interactive; print, json and an unknown mode are one-shot. */
export function phaseOf(mode: string | undefined, idle: boolean): SessionPhase {
	if (mode === "tui" || mode === "rpc") return idle ? "interactive-idle" : "interactive-busy";
	return idle ? "oneshot-idle" : "oneshot-busy";
}

/** Whether the session is in the middle of a run. */
export function isBusy(phase: SessionPhase): boolean {
	return phase === "interactive-busy" || phase === "oneshot-busy";
}

/** Whether the inbox ledger may hold an entry of this class for coalescing. */
export function holdable(cls: DeliveryClass): boolean {
	return cls === "queue";
}
