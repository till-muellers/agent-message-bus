/**
 * The MCP server for one config file: the MCP session on the given lines, the bus connection, the bus tools and, with
 * a `delivery`, the inbox delivered by the delivery command. It answers MCP at once and connects in the background.
 * The process's I/O comes in as dependencies (`index.ts` wires the real ones); `log` is the only diagnostic channel,
 * since the output lines are the protocol.
 */
import pkg from "../../package.json" with { type: "json" };
import { createClient, type FetchLike } from "../pi/lib/bus/client.ts";
import { abortableSleep, type InboxLoopOptions } from "../pi/lib/delivery/inbox-loop.ts";
import type { Runner } from "../pi/lib/process/runner.ts";
import { type McpConfig, readConfig } from "./config.ts";
import { connect } from "./connection.ts";
import { commandDelivery } from "./delivery-command.ts";
import { createMcpInbox, type McpInbox } from "./inbox.ts";
import { type Handler, serveJsonRpc } from "./jsonrpc.ts";
import { mcpHandler } from "./mcp-protocol.ts";
import { busTools, createToolRunner } from "./tools.ts";

export const SERVER_NAME = "agent-message-bus";

const USAGE = "usage: agent-message-bus-mcp --config <path to JSON config>";

export interface ServerDeps {
	argv: string[];
	env: NodeJS.ProcessEnv;
	/** The client's messages, one per line. */
	lines: AsyncIterable<string>;
	/** Writes one answer line. */
	write(line: string): void;
	log(message: string): void;
	fetchFn: FetchLike;
	run: Runner;
	sleep?: NonNullable<InboxLoopOptions["sleep"]>;
}

/** The value of `--config`, if given. */
function configPath(argv: readonly string[]): string | undefined {
	const at = argv.indexOf("--config");
	return at === -1 ? undefined : argv[at + 1];
}

/** One running server: the MCP handler, and the stop of the connection and the inbox. */
interface Session {
	handler: Handler;
	stop(): void;
}

/** Connects, builds the tools and, with a delivery, the inbox. */
function startSession(config: McpConfig, deps: ServerDeps): Session {
	const client = createClient(deps.fetchFn);
	const sleep = deps.sleep ?? abortableSleep;
	let inbox: McpInbox | undefined;
	const connection = connect({ config, client, fetchFn: deps.fetchFn, sleep, log: deps.log, onConnected: () => inbox?.open() });
	if (config.delivery) {
		const deliver = commandDelivery(config.delivery, deps.env, deps.run);
		const onRejected = () => connection.deactivate("token rejected");
		inbox = createMcpInbox({ client, getActive: connection.getActive, log: deps.log, deliver, sleep, onRejected });
	}
	const tools = createToolRunner(busTools({ delivery: config.delivery !== undefined, descriptions: config.descriptions }), { space: config.space, callBus: connection.callBus });
	const handler = mcpHandler({ info: { name: SERVER_NAME, version: pkg.version }, tools: () => tools.list, call: tools.call });
	const stop = (): void => {
		connection.stop();
		inbox?.stop();
	};
	return { handler, stop };
}

/** Serves MCP until the input ends; the exit code: 0, or 2 for a missing or invalid config. */
export async function runServer(deps: ServerDeps): Promise<number> {
	const path = configPath(deps.argv);
	if (!path) {
		deps.log(USAGE);
		return 2;
	}
	const loaded = await readConfig(path, deps.env);
	if (loaded.kind === "invalid") {
		for (const problem of loaded.problems) deps.log(`config: ${problem}`);
		return 2;
	}
	const session = startSession(loaded.config, deps);
	await serveJsonRpc(deps.lines, deps.write, session.handler);
	session.stop();
	return 0;
}
