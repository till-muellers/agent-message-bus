/**
 * The bus connection of the MCP server: it starts in the background (`pi/lib/connection/start.ts`: the server's
 * protocol, then `bus_whoami`, which must name the configured agent in the configured space), so the MCP session
 * answers at once. Until the identity is confirmed, and after the token was rejected, a bus call fails with
 * `unavailable` and the reason.
 */
import { BusError, type BusClient, type FetchLike } from "../pi/lib/bus/client.ts";
import type { ActiveCredentials } from "../pi/lib/bus/credentials.ts";
import { errorMessage } from "../pi/lib/bus/errors.ts";
import { startRuntime } from "../pi/lib/connection/start.ts";
import type { McpConfig } from "./config.ts";

export interface ConnectionDeps {
	config: McpConfig;
	client: BusClient;
	fetchFn: FetchLike;
	sleep(ms: number, signal: AbortSignal): Promise<void>;
	log(message: string): void;
	/** The bus confirmed the identity. */
	onConnected(): void;
}

export interface Connection {
	/** The credentials while the identity is confirmed. */
	getActive(): ActiveCredentials | undefined;
	/** Calls a bus tool as the configured agent. */
	callBus(tool: string, args: Record<string, unknown>): Promise<unknown>;
	/** Ends the connection for good, with the reason later calls fail with. */
	deactivate(reason: string): void;
	stop(): void;
}

export function connect(deps: ConnectionDeps): Connection {
	const { config, client, log } = deps;
	const abort = new AbortController();
	const credentials: ActiveCredentials = { url: config.url, token: config.token };
	let active = false;
	let status = "not connected to the bus yet";
	const deactivate = (reason: string): void => {
		active = false;
		status = reason;
		log(`not connected: ${reason}`);
	};
	const start = { serverUrl: config.url, token: config.token, name: config.name, space: config.space };
	void startRuntime(start, { client, fetchFn: deps.fetchFn, sleep: deps.sleep, signal: abort.signal }).then(
		outcome => {
			if (outcome.kind === "refused") deactivate(outcome.notice);
			if (outcome.kind !== "connected") return;
			active = true;
			log(`connected to ${config.url} as ${config.name} in ${config.space}`);
			deps.onConnected();
		},
		(error: unknown) => deactivate(errorMessage(error)),
	);
	return {
		getActive: () => (active ? credentials : undefined),
		async callBus(tool, args) {
			if (!active) throw new BusError("unavailable", status);
			return client.callTool(config.url, config.token, tool, args);
		},
		deactivate,
		stop: () => abort.abort(),
	};
}
