/**
 * The bus tools the MCP server offers, under their bus names: send a direct message, read the inbox, list the
 * participants, and, only when the server delivers nothing itself, acknowledge the inbox. The space is the configured
 * one: no schema has it and every call that needs it gets it filled in. A configured description replaces a tool's own.
 */
import { errorMessage } from "../pi/lib/bus/errors.ts";
import type { Entry } from "../pi/lib/bus/entry.ts";
import type { JsonSchema } from "../pi/lib/bus/json-schema.ts";
import { envelope } from "../pi/lib/render/envelope.ts";
import { receiptText } from "../pi/lib/render/send-receipt.ts";
import type { McpTool, ToolResult } from "./mcp-protocol.ts";

/** Every tool the server can offer, in the order it lists them. */
export const TOOL_NAMES = ["bus_send_direct", "bus_inbox_read", "bus_inbox_ack", "bus_list_participants"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** A tool with what the server needs to run it. */
export interface BusTool extends McpTool {
	name: ToolName;
	/** The call carries the configured space. */
	spaced: boolean;
	/** The model-facing text of the bus's result. */
	text(result: unknown): string;
}

export interface BusToolsOptions {
	/** The server delivers incoming entries itself, so it acks them and the model never does. */
	delivery: boolean;
	/** Configured descriptions that replace the tools' own. */
	descriptions: Partial<Record<ToolName, string>>;
}

const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

const isEntries = (value: unknown): value is Entry[] =>
	Array.isArray(value) && value.every((item: unknown) => typeof item === "object" && item !== null && "id" in item && typeof item.id === "number");

/** The entries as envelopes, then the newest id, which `after` reads on from and the ack takes. */
function inboxText(result: unknown, ack: boolean): string {
	if (!isEntries(result)) return JSON.stringify(result);
	if (result.length === 0) return "No entries are waiting.";
	const newest = Math.max(...result.map(entry => entry.id));
	const hint = ack ? ` Acknowledge them with bus_inbox_ack {upTo: ${newest}} once handled.` : "";
	return [...result.map(entry => envelope(entry, { spaceInHints: false })), `Entries up to id ${newest}.${hint}`].join("\n");
}

const SEND_DIRECT: BusTool = {
	name: "bus_send_direct",
	description: "Sends a message to one participant of the space. The result says whether it reached a connected participant or waits in its inbox.",
	inputSchema: object({ to: { type: "string", description: "The participant's name." }, body: { type: "string", description: "The message, 1..65536 bytes." } }, ["to", "body"]),
	annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	spaced: true,
	text: result => receiptText("direct", result) ?? JSON.stringify(result),
};

function inboxRead(delivery: boolean): BusTool {
	const then = delivery
		? "New entries are also delivered to you by themselves; use this to look at what is still waiting."
		: "Acknowledge the entries you handled with bus_inbox_ack.";
	return {
		name: "bus_inbox_read",
		description: `Returns the inbox entries still waiting for you, oldest first, without removing them. ${then}`,
		inputSchema: object({
			after: { type: "integer", description: "Only entries with an id greater than this; default 0." },
			limit: { type: "integer", description: "At most this many entries, 1..500; default 100." },
		}),
		annotations: { readOnlyHint: true },
		spaced: false,
		text: result => inboxText(result, !delivery),
	};
}

const INBOX_ACK: BusTool = {
	name: "bus_inbox_ack",
	description: "Removes your inbox entries with an id up to upTo. Acknowledge only what you handled.",
	inputSchema: object({ upTo: { type: "integer", description: "The highest entry id to acknowledge." } }, ["upTo"]),
	annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
	spaced: false,
	text: result => JSON.stringify(result),
};

const LIST_PARTICIPANTS: BusTool = {
	name: "bus_list_participants",
	description:
		"Lists the participants of the space with their role and whether each is connected now; offlineSince says since when one is not.",
	inputSchema: object({}),
	annotations: { readOnlyHint: true },
	spaced: true,
	text: result => JSON.stringify(result),
};

/** The tools the server offers, with the configured descriptions. */
export function busTools({ delivery, descriptions }: BusToolsOptions): BusTool[] {
	const tools = delivery ? [SEND_DIRECT, inboxRead(true), LIST_PARTICIPANTS] : [SEND_DIRECT, inboxRead(false), INBOX_ACK, LIST_PARTICIPANTS];
	return tools.map(tool => ({ ...tool, description: descriptions[tool.name] ?? tool.description }));
}

export interface ToolRunnerDeps {
	space: string;
	/** Calls a bus tool with the server's credentials. */
	callBus(tool: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface ToolRunner {
	/** The tools as `tools/list` lists them. */
	list: McpTool[];
	/** Runs a listed tool; a failure is an error result reading `<code>: <message>`. */
	call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

/** The arguments the tool's schema declares, the space added when the tool needs it; anything else is dropped. */
function busArgs(tool: BusTool, args: Record<string, unknown>, space: string): Record<string, unknown> {
	const declared = Object.keys(tool.inputSchema.properties ?? {});
	const picked = Object.fromEntries(Object.entries(args).filter(([key]) => declared.includes(key)));
	return tool.spaced ? { ...picked, space } : picked;
}

export function createToolRunner(tools: readonly BusTool[], deps: ToolRunnerDeps): ToolRunner {
	return {
		list: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })),
		async call(name, args) {
			const tool = tools.find(candidate => candidate.name === name);
			try {
				if (!tool) throw new Error(`unknown tool: ${name}`);
				const text = tool.text(await deps.callBus(name, busArgs(tool, args, deps.space)));
				return { content: [{ type: "text", text }] };
			} catch (error) {
				return { content: [{ type: "text", text: errorMessage(error) }], isError: true };
			}
		},
	};
}
