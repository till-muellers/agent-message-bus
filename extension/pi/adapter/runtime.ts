/**
 * One adapter runtime: the bus connection of one pi session instance (`specs/pi-adapter/analysis.md` §4.1). It starts in
 * the background, so `session_start` never waits for the network: identity check, context block data, tool
 * registration, and only then the inbox stream, so an entry never starts a run whose tool list lacks the bus tools.
 * Every bus call, the model's and a companion's, goes through `call`, which fills in the configured space.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BusError, type BusClient, type FetchLike, type RemoteTool } from "../../client/bus/client.ts";
import type { ActiveCredentials } from "../../client/bus/credentials.ts";
import type { Entry } from "../../client/bus/entry.ts";
import { errorMessage } from "../../client/bus/errors.ts";
import { mainBlock } from "../../client/context/context-block.ts";
import { createGuide } from "../../client/context/guide.ts";
import { createIdentityCache } from "../../client/context/identity-cache.ts";
import type { ConnectionState } from "../../client/delivery/bus-events.ts";
import { createBusEvents } from "../../client/delivery/bus-events.ts";
import { busWait, type WaitArgs } from "../../client/delivery/bus-wait.ts";
import { phaseOf } from "../../client/delivery/delivery-class.ts";
import type { InboxLoopOptions } from "../../client/delivery/inbox-loop.ts";
import { labelOf } from "../../client/render/entry-label.ts";
import type { BusConfig } from "./config.ts";
import { piLines } from "./host-lines.ts";
import { createPiInbox, type PiInbox } from "./inbox.ts";
import { isLedgerTool } from "./ledger.ts";
import type { ProcessState } from "./process-state.ts";
import { type SpaceRole, startRuntime, TOKEN_REJECTED } from "../../client/connection/start.ts";
import { busTools, refuseSpace } from "./tools.ts";

export interface RuntimeDeps {
	pi: ExtensionAPI;
	ctx: ExtensionContext;
	config: BusConfig;
	client: BusClient;
	fetchFn: FetchLike;
	sleep: NonNullable<InboxLoopOptions["sleep"]>;
	state: ProcessState;
	/** Shows a notice as pi shows warnings. */
	report(message: string): void;
	now(): number;
}

export interface Runtime {
	/** The connection state for `/agent-message-bus`. */
	status(): string;
	/** A model request carried these entries. */
	consume(ids: readonly number[]): void;
	/** The agent-bus-context block; undefined until the identity is known. */
	block(): string | undefined;
	/** Runs a ledger tool as the session's identity in the configured space. */
	call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
	/** Session end: the start and the stream stop; calls keep working until pi drops this runtime. */
	stop(): void;
}

const unavailable = (why: string) => new BusError("unavailable", why);

/** Whether a topic entry was created before this process first opened its stream (§4.6). */
function staleTopic(state: ProcessState): (entry: Entry) => boolean {
	return entry => labelOf(entry).about === "topic" && state.firstStreamOpenAt !== undefined && Date.parse(entry.createdAt) < state.firstStreamOpenAt;
}

export function createRuntime(deps: RuntimeDeps): Runtime {
	const { pi, ctx, config, client } = deps;
	const abort = new AbortController();
	// After session_shutdown pi drops this runtime and its ctx: late results of the start or the stream stay silent.
	const report = (message: string): void => {
		if (!abort.signal.aborted) deps.report(message);
	};
	const credentials: ActiveCredentials = { url: config.serverUrl, token: config.token };
	let active = false;
	let status = "connecting";
	let stream: Exclude<ConnectionState, "logged-out"> | undefined;
	let registered: string[] = [];
	const getActive = () => (active ? credentials : undefined);
	const events = createBusEvents(pi.events, () => ({ agent: config.name, space: config.space }), report);
	const identity = createIdentityCache({ client, getActive });
	const guide = createGuide(() => client.fetchGuide(config.serverUrl, config.token), report);
	// The guide names the bus tools, so a model that has none (`deferred` exposure) never gets it.
	const withGuide = config.guide === "server" && config.exposure === "direct";
	const connection = (state: ConnectionState): void => {
		stream = state === "logged-out" ? undefined : state;
		events.connection(state);
	};
	const inbox: PiInbox = createPiInbox({
		pi,
		client,
		getActive,
		notActive: () => unavailable("the bus extension is not active"),
		warn: report,
		phase: () => phaseOf(ctx.mode, ctx.isIdle()),
		envelope: { spaceInHints: false, replyHints: config.replyHints },
		events: { entry: events.entry, connection },
		unseen: config.staleTopicMessages === "ack-unseen" ? staleTopic(deps.state) : undefined,
		opened: () => void (deps.state.firstStreamOpenAt ??= deps.now()),
		rejected: () => deactivate(TOKEN_REJECTED),
		sleep: deps.sleep,
	});

	function deactivate(reason: string): void {
		active = false;
		if (abort.signal.aborted) return;
		status = `inactive: ${reason}`;
		const bus = new Set(registered);
		pi.setActiveTools(pi.getActiveTools().filter(name => !bus.has(name)));
		connection("logged-out");
		report(`${reason}; bus tools deactivated`);
	}

	async function call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
		if (!isLedgerTool(tool)) throw unavailable(`${tool} is not a tool of this extension`);
		if (!active) throw unavailable("the bus extension is not active");
		refuseSpace(args);
		if (tool === "bus_wait") return busWait(args as WaitArgs, inbox.wait, signal);
		return client.callTool(config.serverUrl, config.token, tool, { ...args, space: config.space }, { signal });
	}

	function register(remote: readonly RemoteTool[], role: SpaceRole): void {
		const envelope = { spaceInHints: false, replyHints: config.replyHints };
		const tools = busTools(remote, config.tools, { exposure: config.exposure, role, envelope, call });
		for (const tool of tools) pi.registerTool(tool);
		registered = tools.map(tool => tool.name);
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
		register(outcome.tools, outcome.role);
		status = "active";
		inbox.open();
	}

	void begin().catch(error => {
		active = false;
		status = `inactive: ${errorMessage(error)}`;
		report(errorMessage(error));
	});

	return {
		status: () => (status === "active" && stream ? `active, inbox ${stream}` : status),
		consume: inbox.consume,
		block() {
			const id = identity.current();
			if (!id || !active) return undefined;
			return mainBlock(id, withGuide ? guide.text() : undefined, piLines(config.space, config.exposure));
		},
		call,
		stop() {
			abort.abort();
			inbox.stop();
		},
	};
}
