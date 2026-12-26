/** The bus session's host in pi: messages into the session, tools for the model, events for companion extensions. */
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type BusConfig, type BusHost, type BusTool, createBusEvents, phaseOf, turnLines } from "../../client/index.ts";
import type { TSchema } from "typebox";
import { piMechanism } from "./mechanisms.ts";

/** `report` shows a notice as pi shows warnings. */
export function createPiHost(pi: ExtensionAPI, ctx: ExtensionContext, { name, space }: BusConfig, report: (message: string) => void): BusHost {
	const events = createBusEvents(pi.events, () => ({ agent: name, space }), report);
	return {
		phase: () => phaseOf(ctx.mode, ctx.isIdle()),
		handOver(message, cls, phase) {
			const mechanism = piMechanism(cls, phase);
			pi.sendMessage(message, mechanism);
			return mechanism.deliverAs;
		},
		offerTools(tools, exposure) {
			for (const tool of tools) pi.registerTool(piTool(tool, exposure));
		},
		withdrawTools(names) {
			const withdrawn = new Set(names);
			pi.setActiveTools(pi.getActiveTools().filter(active => !withdrawn.has(active)));
		},
		entry: events.entry,
		connection: events.connection,
		contextLines: turnLines,
		report,
	};
}

/** The tool as pi registers it; pi validates plain JSON Schema and reports a thrown error to the model. */
export function piTool({ name, description, inputSchema, annotations, execute }: BusTool, exposure: "direct" | "deferred"): ToolDefinition {
	return {
		name,
		label: name,
		description,
		parameters: inputSchema as unknown as TSchema,
		exposure,
		annotations,
		async execute(_toolCallId, params: Record<string, unknown>, signal) {
			return { content: [{ type: "text", text: await execute(params, signal) }], details: undefined };
		},
	};
}
