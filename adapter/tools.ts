/**
 * The bus tools as pi tools (`specs/pi-adapter/analysis.md` §3.1): the ledger's tools that the server serves and the
 * configuration selects, under their bus names, with the server's description and JSON Schema (pi validates plain JSON
 * Schema). The space is the configured one: it leaves every schema and is filled in on each call (`runtime.ts`). A member's schemas
 * lose `critical`, which the server would refuse. `bus_wait` is local and keeps the server's schema without `after`.
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { BusError, type RemoteTool } from "../lib/bus/client.ts";
import { errorMessage } from "../lib/bus/errors.ts";
import type { JsonSchema } from "../lib/bus/json-schema.ts";
import { waitSchema, waitText } from "../lib/delivery/bus-wait.ts";
import type { EnvelopeOptions } from "../lib/render/envelope.ts";
import { receiptText } from "../lib/render/send-receipt.ts";
import { LEDGER, LEDGER_TOOLS, type LedgerRow, type LedgerTool, WAIT_DESCRIPTION } from "./ledger.ts";

/** The agent's role in its space: only leaders and admins may send critical messages. */
export type SpaceRole = "admin" | "leader" | "member";

export interface BusToolDeps {
	exposure: "direct" | "deferred";
	role: SpaceRole;
	/** How the envelopes `bus_wait` returns end. */
	envelope: EnvelopeOptions;
	/** Runs a tool as the session's identity in the configured space: the server's, or the local `bus_wait`. */
	call(tool: LedgerTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}

/** The schema the model sees: without `space`, and without `critical` for a member. */
export function modelSchema(schema: JsonSchema, role: SpaceRole): JsonSchema {
	const hidden = new Set(role === "member" ? ["space", "critical"] : ["space"]);
	const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([key]) => !hidden.has(key)));
	const required = schema.required?.filter(key => !hidden.has(key));
	return { ...schema, properties, ...(required ? { required } : {}) };
}

/** A model or companion that names a space anyway is refused: the configuration fixes it. */
export function refuseSpace(args: Record<string, unknown>): void {
	if ("space" in args) throw new BusError("invalid", "space is fixed by the configuration; leave it out");
}

/** The text of a tool's result: a receipt for a send, envelopes for `bus_wait`, else compact JSON. */
function resultText(tool: LedgerTool, value: unknown, envelope: EnvelopeOptions): string {
	const row: LedgerRow = LEDGER[tool];
	const text = tool === "bus_wait" ? waitText(value, envelope) : row.send ? receiptText(row.send, value) : undefined;
	return text ?? JSON.stringify(value);
}

/** Runs a tool body; an error is rethrown as `<code>: <message>`, which pi reports to the model as an error result. */
async function run(tool: LedgerTool, body: () => Promise<unknown>, envelope: EnvelopeOptions) {
	try {
		const text = resultText(tool, await body(), envelope);
		return { content: [{ type: "text" as const, text }], details: undefined };
	} catch (error) {
		throw new Error(errorMessage(error), { cause: error });
	}
}

function definition(remote: RemoteTool, tool: LedgerTool, deps: BusToolDeps): ToolDefinition {
	const wait = tool === "bus_wait";
	const schema = wait ? waitSchema(remote.inputSchema) : modelSchema(remote.inputSchema, deps.role);
	return {
		name: tool,
		label: tool,
		description: wait ? WAIT_DESCRIPTION : remote.description,
		parameters: schema as unknown as TSchema,
		exposure: deps.exposure,
		annotations: LEDGER[tool].annotations,
		execute: (_toolCallId, params: Record<string, unknown>, signal) =>
			run(tool, () => deps.call(tool, params, signal), deps.envelope),
	};
}

/** The definitions of the selected tools the server serves, in the ledger's order. */
export function busTools(remote: readonly RemoteTool[], selected: readonly LedgerTool[], deps: BusToolDeps): ToolDefinition[] {
	const served = new Map(remote.map(tool => [tool.name, tool]));
	return LEDGER_TOOLS.filter(tool => selected.includes(tool)).flatMap(tool => {
		const server = served.get(tool);
		return server ? [definition(server, tool, deps)] : [];
	});
}
