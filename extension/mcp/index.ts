/**
 * agent-message-bus as a stdio MCP server, for any harness that launches MCP servers (`README.md`):
 * `node agent-message-bus-mcp.js --config <path>`. MCP runs on stdin/stdout, diagnostics go to stderr.
 *
 * This file is wiring only: the process's real I/O, network and child processes.
 */
import { spawnRunner } from "../pi/lib/process/runner.ts";
import { runServer } from "./server.ts";
import { inputLines } from "./stdin-lines.ts";

void runServer({
	argv: process.argv.slice(2),
	env: process.env,
	lines: inputLines(process.stdin),
	write: line => process.stdout.write(`${line}\n`),
	log: message => process.stderr.write(`agent-message-bus-mcp: ${message}\n`),
	fetchFn: fetch,
	run: spawnRunner,
}).then(code => process.exit(code));
