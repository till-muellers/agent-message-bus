/**
 * The MCP methods a tools-only server answers (MCP 2025-06-18, older versions it also speaks): `initialize`, `ping`,
 * `tools/list` and `tools/call`; the client's notifications need no answer. Anything else is not found.
 */
import type { JsonSchema } from "../pi/lib/bus/json-schema.ts";
import { type Handler, INVALID_PARAMS, METHOD_NOT_FOUND, RpcError } from "./jsonrpc.ts";

/** The protocol versions the server speaks, newest first. */
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];

/** The MCP tool annotations a client may show or use for permissions. */
export interface ToolAnnotations {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

/** A tool as `tools/list` lists it. */
export interface McpTool {
	name: string;
	description: string;
	inputSchema: JsonSchema;
	annotations?: ToolAnnotations;
}

/** What `tools/call` answers: text content, `isError` when the tool failed. */
export interface ToolResult {
	content: { type: "text"; text: string }[];
	isError?: true;
}

export interface McpServerDeps {
	info: { name: string; version: string };
	tools(): McpTool[];
	call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The version the client asked for when the server speaks it, else the newest the server speaks. */
function negotiate(params: unknown): string {
	const asked = isObject(params) ? params.protocolVersion : undefined;
	return typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL;
}

async function callTool(params: unknown, deps: McpServerDeps): Promise<ToolResult> {
	const args = isObject(params) ? (params.arguments ?? {}) : undefined;
	if (!isObject(params) || typeof params.name !== "string" || !isObject(args)) throw new RpcError(INVALID_PARAMS, "tools/call needs a name and object arguments");
	const name = params.name;
	if (!deps.tools().some(tool => tool.name === name)) throw new RpcError(INVALID_PARAMS, `unknown tool: ${name}`);
	return deps.call(name, args);
}

export function mcpHandler(deps: McpServerDeps): Handler {
	return async (method, params) => {
		if (method.startsWith("notifications/")) return undefined;
		switch (method) {
			case "initialize":
				return { protocolVersion: negotiate(params), capabilities: { tools: { listChanged: false } }, serverInfo: deps.info };
			case "ping":
				return {};
			case "tools/list":
				return { tools: deps.tools() };
			case "tools/call":
				return callTool(params, deps);
			default:
				throw new RpcError(METHOD_NOT_FOUND, `method not found: ${method}`);
		}
	};
}
