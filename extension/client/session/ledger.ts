/**
 * The tools a bus session offers: the messaging tools of one space and the local `bus_wait`, in the ledger's order, each
 * with the MCP annotations a permission check reads.
 */
import type { SendKind } from "../render/send-receipt.ts";

/** MCP's hints on what a tool does. */
export interface ToolAnnotations {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

/** What a tool does, as MCP annotations; `send` marks the tools whose result is a delivery receipt. */
export interface LedgerRow {
	annotations: ToolAnnotations;
	send?: SendKind;
}

/** Reads and `bus_wait`: they change nothing. */
const READ: LedgerRow = { annotations: { readOnlyHint: true } };
/** They reach other agents. */
const REACHES_OTHERS: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
/** Subscribing again changes nothing. */
const IDEMPOTENT: LedgerRow = { annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } };

export const LEDGER = {
	bus_send_direct: { annotations: REACHES_OTHERS, send: "direct" },
	bus_list_topics: READ,
	bus_create_topic: { annotations: REACHES_OTHERS },
	bus_subscribe_topic: IDEMPOTENT,
	bus_unsubscribe_topic: IDEMPOTENT,
	bus_send_topic: { annotations: REACHES_OTHERS, send: "topic" },
	bus_list_topic_subscribers: READ,
	bus_close_topic: { annotations: { readOnlyHint: false, destructiveHint: true } },
	bus_list_participants: READ,
	bus_space_overview: READ,
	bus_wait: READ,
} as const satisfies Record<string, LedgerRow>;

export type LedgerTool = keyof typeof LEDGER;

/** The ledger's tools in its order: the default of the `tools` setting. */
export const LEDGER_TOOLS = Object.keys(LEDGER) as LedgerTool[];

/** Whether a name is one of the ledger's tools. */
export function isLedgerTool(name: string): name is LedgerTool {
	return Object.hasOwn(LEDGER, name);
}

/** The model-facing description of the local `bus_wait`; the other tools keep the server's. */
export const WAIT_DESCRIPTION =
	"Waits for an inbox entry instead of ending your turn: returns as soon as one matches, or [] after timeoutSeconds. Entries that do not match still reach you as usual; one arriving during the wait ends it early with [] and follows right after.";
