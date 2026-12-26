/**
 * The bus tools of a session: the ledger's tools that the server serves and the configuration selects, under their bus
 * names, with the server's description and JSON Schema. The space is the configured one: it leaves every schema and is
 * filled in on each call (`runtime.ts`). A member's schemas lose `critical`, which the server would refuse. `bus_wait`
 * is local and keeps the server's schema without `after`.
 */
import { BusError, type RemoteTool } from "../bus/client.ts";
import { errorMessage } from "../bus/errors.ts";
import type { JsonSchema } from "../bus/json-schema.ts";
import type { SpaceRole } from "../connection/start.ts";
import { waitSchema, waitText } from "../delivery/bus-wait.ts";
import type { EnvelopeOptions } from "../render/envelope.ts";
import { receiptText } from "../render/send-receipt.ts";
import { LEDGER, LEDGER_TOOLS, type LedgerRow, type LedgerTool, type ToolAnnotations, WAIT_DESCRIPTION } from "./ledger.ts";

export interface BusTool {
	name: LedgerTool;
	description: string;
	inputSchema: JsonSchema;
	annotations: ToolAnnotations;
	/** The text the model reads; an error is thrown as `<code>: <message>`. */
	execute(args: Record<string, unknown>, signal?: AbortSignal): Promise<string>;
}

export interface ToolRunDeps {
	/** How the envelopes `bus_wait` returns end. */
	envelope: EnvelopeOptions;
	/** Runs a tool as the session's identity in the configured space: the server's, or the local `bus_wait`. */
	call(tool: LedgerTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

export interface BusToolDeps extends ToolRunDeps {
	role: SpaceRole;
}

/** The schema the model sees: without `space`, and without `critical` for a member. */
export function modelSchema(schema: JsonSchema, role: SpaceRole): JsonSchema {
	const hidden = new Set(role === "member" ? ["space", "critical"] : ["space"]);
	const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([key]) => !hidden.has(key)));
	const required = schema.required?.filter(key => !hidden.has(key));
	return { ...schema, properties, ...(required ? { required } : {}) };
}

/** Whoever names a space anyway is refused: the configuration fixes it. */
export function refuseSpace(args: Record<string, unknown>): void {
	if ("space" in args) throw new BusError("invalid", "space is fixed by the configuration; leave it out");
}

/** The text of a tool's result: a receipt for a send, envelopes for `bus_wait`, else compact JSON. */
function resultText(tool: LedgerTool, value: unknown, envelope: EnvelopeOptions): string {
	const row: LedgerRow = LEDGER[tool];
	const text = tool === "bus_wait" ? waitText(value, envelope) : row.send ? receiptText(row.send, value) : undefined;
	return text ?? JSON.stringify(value);
}

/** Runs a tool for the model; an error is rethrown as `<code>: <message>`. */
export async function runTool(deps: ToolRunDeps, tool: LedgerTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
	try {
		return resultText(tool, await deps.call(tool, args, signal), deps.envelope);
	} catch (error) {
		throw new Error(errorMessage(error), { cause: error });
	}
}

function definition(remote: RemoteTool, name: LedgerTool, deps: BusToolDeps): BusTool {
	const wait = name === "bus_wait";
	return {
		name,
		description: wait ? WAIT_DESCRIPTION : remote.description,
		inputSchema: wait ? waitSchema(remote.inputSchema) : modelSchema(remote.inputSchema, deps.role),
		annotations: LEDGER[name].annotations,
		execute: (args, signal) => runTool(deps, name, args, signal),
	};
}

/** The selected tools the server serves, in the ledger's order. */
export function busTools(remote: readonly RemoteTool[], selected: readonly LedgerTool[], deps: BusToolDeps): BusTool[] {
	const served = new Map(remote.map(tool => [tool.name, tool]));
	return LEDGER_TOOLS.filter(tool => selected.includes(tool)).flatMap(tool => {
		const server = served.get(tool);
		return server ? [definition(server, tool, deps)] : [];
	});
}
