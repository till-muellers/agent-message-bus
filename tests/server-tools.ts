/** The tools the server serves, read from the generated ledger `server/TOOLS.md`, which a Go golden test keeps in sync with it. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RemoteTool } from "../extension/client/bus/client.ts";
import type { JsonSchema } from "../extension/client/bus/json-schema.ts";

const LEDGER = resolve(import.meta.dir, "..", "server", "TOOLS.md");

/** A row of a tool's argument table: `| name | type | required | description |`. */
const ARGUMENT = /^\| `(\w+)` \| (\w+) \| (yes|no) \| (.*) \|$/gm;

/** The section of one tool: `### <name>`, its description, the argument table. */
function parseTool(section: string): RemoteTool {
	const [name = "", description = ""] = section.split(/\n+/);
	const rows = [...section.matchAll(ARGUMENT)];
	const properties: Record<string, JsonSchema> = Object.fromEntries(rows.map(([, argument, type, , text]) => [argument, { type, description: text }]));
	const required = rows.filter(row => row[3] === "yes").map(row => row[1] ?? "");
	return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

export const SERVER_TOOLS: RemoteTool[] = readFileSync(LEDGER, "utf8")
	.split(/^#{2,3} /m)
	.filter(section => section.startsWith("bus_"))
	.map(parseTool);
