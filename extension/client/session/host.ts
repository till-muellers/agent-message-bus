/** The seam between a bus session and the harness it runs in: each harness implements it once. */
import type { DeliveryClass, Entry } from "../bus/entry.ts";
import type { ConnectionState } from "../delivery/bus-events.ts";
import type { SessionPhase } from "../delivery/delivery-class.ts";
import type { BusMessage } from "../render/details.ts";
import type { BusTool } from "./tools.ts";

/** What the harness does for a bus session. Nothing is called once `BusSession.stop` returned, but `contextLines` for a `block()`. */
export interface BusHost {
	/** What the session is doing right now. */
	phase(): SessionPhase;
	/**
	 * Puts the message into the session; returns the harness's word for how, for the entry event. The session treats
	 * its entries as handed over from here on, also when this throws: whatever no model request carries stays
	 * unacknowledged and comes again with the next `BusSession`.
	 */
	handOver(message: BusMessage, cls: DeliveryClass, phase: SessionPhase): string;
	/** Offers the tools: `direct` to the model, `deferred` only to other plugins. Called once, before the first entry. */
	offerTools(tools: BusTool[], exposure: "direct" | "deferred"): void;
	/** The server rejected the token: the offered tools no longer work. */
	withdrawTools(names: string[]): void;
	/** Tells other plugins of an entry that `handOver` put into the session. */
	entry(entry: Entry, deliverAs: string): void;
	/** Tells other plugins of a change of the connection. */
	connection(state: ConnectionState): void;
	/** What only sessions of this harness need to know, for the context block. */
	contextLines(space: string, exposure: "direct" | "deferred"): string[];
	/** Shows a problem to whoever looks after the agent. A `passing` one, such as a lost connection, needs nobody to fix it. */
	report(message: string, passing: boolean): void;
}
