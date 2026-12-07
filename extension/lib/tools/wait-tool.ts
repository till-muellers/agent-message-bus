/**
 * `bus_wait` in omp: a local tool with the server tool's name and description and its schema without `after`; it waits
 * as the host-neutral `bus_wait` does (`pi/lib/delivery/bus-wait.ts`, `docs/design/arch/client.md` §3.4). The tool is
 * `interruptible`: an entry queued for the model ends the wait with [] and reaches the model itself.
 */
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { RemoteTool } from "../../pi/lib/bus/client.ts";
import { busWait, type WaitArgs, type WaitDeps, waitSchema, waitText } from "../../pi/lib/delivery/bus-wait.ts";
import { toZod } from "../bus/schema.ts";
import { presentationOf } from "./tool-policy.ts";
import { type ToolResult, toolResult } from "./tool-result.ts";

/**
 * omp's agent loop aborts the signal of a running `interruptible` tool with the interrupt reason once an aside, steer or
 * interrupt is queued; `ToolDefinition` does not declare the field, `applyToolProxy` copies it onto the running tool.
 */
export type WaitToolDefinition = Parameters<ExtensionAPI["registerTool"]>[0] & { interruptible: true };

/** The local `bus_wait` of a main session, built on the server tool `tool` from `GET /v1/tools`, whose name it keeps. */
export function waitToolDefinition(pi: ExtensionAPI, tool: RemoteTool, deps: WaitDeps): WaitToolDefinition {
	return {
		name: tool.name,
		label: tool.name,
		description: tool.description,
		parameters: toZod(waitSchema(tool.inputSchema), pi.zod),
		...presentationOf(tool.name),
		interruptible: true,
		execute: (_toolCallId: string, params: WaitArgs, signal: AbortSignal | undefined): Promise<ToolResult> =>
			toolResult(() => busWait(params, deps, signal), value => waitText(value)),
	};
}
