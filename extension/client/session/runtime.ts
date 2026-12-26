/**
 * The bus connection of one agent session, behind the harness it runs in (`BusHost`). It starts in the background, so
 * nothing waits for the network: identity check, context block data, the tools, and only then the inbox stream, so an
 * entry never starts a run whose tool list lacks the bus tools. Every bus call, the model's and another plugin's, goes
 * through `call`, which fills in the configured space.
 */
import { BusError, type BusClient, type FetchLike, type RemoteTool } from "../bus/client.ts";
import type { ActiveCredentials } from "../bus/credentials.ts";
import type { Entry } from "../bus/entry.ts";
import { errorMessage } from "../bus/errors.ts";
import { type SpaceRole, startRuntime, TOKEN_REJECTED } from "../connection/start.ts";
import { mainBlock } from "../context/context-block.ts";
import { createGuide } from "../context/guide.ts";
import { createIdentityCache } from "../context/identity-cache.ts";
import type { ConnectionState } from "../delivery/bus-events.ts";
import { busWait, type WaitArgs } from "../delivery/bus-wait.ts";
import type { InboxLoopOptions } from "../delivery/inbox-loop.ts";
import { labelOf } from "../render/entry-label.ts";
import { type BusConfig, envelopeOptions } from "./config.ts";
import type { BusHost } from "./host.ts";
import { createSessionInbox } from "./inbox.ts";
import { isLedgerTool, type LedgerTool } from "./ledger.ts";
import type { ProcessState } from "./process-state.ts";
import { busTools, refuseSpace, runTool } from "./tools.ts";

export interface BusSessionDeps {
	config: BusConfig;
	client: BusClient;
	fetchFn: FetchLike;
	sleep: NonNullable<InboxLoopOptions["sleep"]>;
	state: ProcessState;
	now(): number;
	host: BusHost;
}

export interface BusSession {
	/** The connection in words, for a person. */
	status(): string;
	/** The last state told to `BusHost.connection`; undefined before the first. */
	connection(): ConnectionState | undefined;
	/** A model request carried these entries: they are acknowledged to the server. */
	consume(ids: readonly number[]): void;
	/** The agent-bus-context block for a model request; undefined until the identity is known. */
	block(): string | undefined;
	/** Runs a ledger tool, offered or not, as the agent in its space: the server's data, or a `BusError`. */
	call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
	/** Like `call`, with the text the model reads for the result or the error. */
	run(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ isError: boolean; text: string }>;
	/** Ends the start and the stream; calls keep working. */
	stop(): void;
}

const unavailable = (why: string) => new BusError("unavailable", why);
const notActive = () => unavailable("the bus extension is not active");

/** Whether a topic entry was created before this process first opened its stream. */
function staleTopic(state: ProcessState): (entry: Entry) => boolean {
	return entry => labelOf(entry).about === "topic" && state.firstStreamOpenAt !== undefined && Date.parse(entry.createdAt) < state.firstStreamOpenAt;
}

export function createBusSession(deps: BusSessionDeps): BusSession {
	const { config, client, host } = deps;
	const abort = new AbortController();
	// After `stop` the harness may have dropped the session: late results of the start or the stream stay silent.
	const report = (message: string): void => {
		if (!abort.signal.aborted) host.report(message, false);
	};
	const reportPassing = (message: string): void => {
		if (!abort.signal.aborted) host.report(message, true);
	};
	const credentials: ActiveCredentials = { url: config.serverUrl, token: config.token };
	let active = false;
	let status = "connecting";
	let state: ConnectionState | undefined;
	let offered: string[] = [];
	const getActive = () => (active ? credentials : undefined);
	const identity = createIdentityCache({ client, getActive });
	const envelope = envelopeOptions(config);
	const toolRuns = { envelope, call };
	const guide = createGuide(() => client.fetchGuide(config.serverUrl, config.token), reportPassing);
	// The guide names the bus tools, so a model that has none (`deferred` exposure) never gets it.
	const withGuide = config.guide === "server" && config.exposure === "direct";
	const connection = (next: ConnectionState): void => {
		state = next;
		host.connection(next);
	};
	const inbox = createSessionInbox({
		host,
		client,
		getActive,
		notActive,
		warn: reportPassing,
		conflict: report,
		envelope,
		connection,
		unseen: config.staleTopicMessages === "ack-unseen" ? staleTopic(deps.state) : undefined,
		opened: () => void (deps.state.firstStreamOpenAt ??= deps.now()),
		rejected: () => deactivate(TOKEN_REJECTED),
		sleep: deps.sleep,
	});

	function deactivate(reason: string): void {
		active = false;
		if (abort.signal.aborted) return;
		status = `inactive: ${reason}`;
		host.withdrawTools(offered);
		connection("logged-out");
		report(`${reason}; bus tools deactivated`);
	}

	async function call(tool: LedgerTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
		if (!active) throw notActive();
		refuseSpace(args);
		if (tool === "bus_wait") return busWait(args as WaitArgs, inbox.wait, signal);
		return client.callTool(config.serverUrl, config.token, tool, { ...args, space: config.space }, { signal });
	}

	function offer(remote: readonly RemoteTool[], role: SpaceRole): void {
		const tools = busTools(remote, config.tools, { ...toolRuns, role });
		offered = tools.map(tool => tool.name);
		host.offerTools(tools, config.exposure);
	}

	async function begin(): Promise<void> {
		const outcome = await startRuntime(config, { client, fetchFn: deps.fetchFn, sleep: deps.sleep, signal: abort.signal });
		if (outcome.kind === "aborted") return;
		if (outcome.kind === "refused") {
			status = `inactive: ${outcome.notice}`;
			return report(outcome.notice);
		}
		active = true;
		await Promise.all([identity.refresh(), withGuide ? guide.load() : undefined]);
		if (abort.signal.aborted) return;
		offer(outcome.tools, outcome.role);
		status = "active";
		inbox.open();
	}

	void begin().catch(error => {
		active = false;
		status = `inactive: ${errorMessage(error)}`;
		report(errorMessage(error));
	});

	return {
		status: () => (status === "active" && state ? `active, inbox ${state}` : status),
		connection: () => state,
		consume: inbox.consume,
		block() {
			const id = identity.current();
			if (!id) return undefined;
			return mainBlock(id, withGuide ? guide.text() : undefined, host.contextLines(config.space, config.exposure));
		},
		async call(tool, args, signal) {
			return call(ledgerTool(tool), args, signal);
		},
		async run(tool, args, signal) {
			try {
				return { isError: false, text: await runTool(toolRuns, ledgerTool(tool), args, signal) };
			} catch (error) {
				return { isError: true, text: errorMessage(error) };
			}
		},
		stop() {
			abort.abort();
			inbox.stop();
		},
	};
}

function ledgerTool(name: string): LedgerTool {
	if (!isLedgerTool(name)) throw unavailable(`${name} is not a tool of this extension`);
	return name;
}
