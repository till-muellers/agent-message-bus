/** The tools the server serves, read from the generated ledger `server/TOOLS.md`, which a Go golden test keeps in sync with it. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RemoteTool } from "../extension/client/bus/client.ts";
import type { JsonSchema } from "../extension/client/bus/json-schema.ts";

const LEDGER = readFileSync(resolve(import.meta.dir, "..", "server", "TOOLS.md"), "utf8");

/** The index lists the server's tools; the ledger also has a section on the omp plugin's own `bus_spawn_worker`. */
const SERVED = new Set([...LEDGER.matchAll(/^\| \[(bus_\w+)\]\(#/gm)].map(match => match[1]));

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

export const SERVER_TOOLS: RemoteTool[] = LEDGER.split(/^#{2,3} /m)
	.map(parseTool)
	.filter(tool => SERVED.has(tool.name));
