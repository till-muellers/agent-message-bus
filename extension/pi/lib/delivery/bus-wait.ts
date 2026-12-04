/**
 * What a local `bus_wait` does, whatever host registers it (`docs/design/arch/client.md` §3.4): it returns the entries as
 * the same envelopes push delivery shows, `[]` on timeout. With the session's own inbox stream it returns the entries
 * the inbox ledger still holds at once, else it waits in the ledger, so the entries it returns never reach the host a
 * second time; the ledger counts them as consumed. Without one it forwards the call to the server's `bus_wait`, which
 * acks nothing. What a forwarded call returns is claimed from the ledger: an entry the session's stream delivered
 * meanwhile is left out, and one it delivers later is skipped there. When that leaves nothing, the call waits on after
 * the newest entry for the time left (in the ledger once the session's stream is open, else at the server), so [] still
 * means timeout.
 */
import { BusError, type BusClient } from "../bus/client.ts";
import type { ActiveCredentials } from "../bus/credentials.ts";
import type { Entry } from "../bus/entry.ts";
import type { JsonSchema } from "../bus/json-schema.ts";
import { type EnvelopeOptions, envelope } from "../render/envelope.ts";
import type { SenderReach } from "./sender-reach.ts";
import type { WaitFilter } from "./waiters.ts";

export const WAIT_TOOL = "bus_wait";

/** The arguments of `bus_wait` (contracts.md §2.5). */
export interface WaitArgs extends WaitFilter {
	timeoutSeconds?: number;
}

/** What `bus_wait` uses of the inbox ledger of the session's open stream; the entries it returns count as consumed there. */
export interface WaitSource {
	takeHeld(filter: WaitFilter): Entry[];
	awaitEntry(filter: WaitFilter, ms: number, signal?: AbortSignal): Promise<Entry[]>;
}

/** What a forwarded `bus_wait` uses of the inbox ledger of the current connection start. */
export interface ClaimView {
	/** The entries the session's stream has not delivered, claimed and consumed. */
	claimFromServer(entries: readonly Entry[]): Entry[];
}

export interface WaitDeps {
	/** The ledger of the session's open inbox stream; undefined while the session holds none. */
	source(): WaitSource | undefined;
	/** Claims what a forwarded call returned. */
	claims: ClaimView;
	/** Calls the server's `bus_wait` with a transport timeout. */
	forward(args: WaitArgs, timeoutMs: number, signal?: AbortSignal): Promise<unknown>;
}

const DEFAULT_SECONDS = 30;
const MAX_SECONDS = 300;
/** The transport outlives the server's wait by this margin (contracts.md §2.5, CR-7). */
const TRANSPORT_MARGIN_MS = 10_000;

function waitSeconds({ timeoutSeconds = DEFAULT_SECONDS }: WaitArgs): number {
	if (timeoutSeconds < 1 || timeoutSeconds > MAX_SECONDS) throw new BusError("invalid", `timeoutSeconds must be 1..${MAX_SECONDS}`);
	return timeoutSeconds;
}

const isEntry = (value: unknown): value is Entry => typeof (value as { id?: unknown } | null)?.id === "number";

/** In the ledger: the held entries matching `args` at once, else the next one within `ms`. */
async function local(source: WaitSource, args: WaitArgs, ms: number, signal?: AbortSignal): Promise<Entry[]> {
	const filter = { from: args.from, threadId: args.threadId, after: args.after };
	const held = source.takeHeld(filter);
	return held.length > 0 ? held : source.awaitEntry(filter, ms, signal);
}

/**
 * The server's answer without the entries the session's own stream delivered; the rest are claimed. When the stream
 * had delivered every entry of the answer, it waits on after the newest one until the deadline: in the ledger once the
 * session's stream is open, else at the server again.
 */
async function forwarded(args: WaitArgs, seconds: number, deps: WaitDeps, signal?: AbortSignal): Promise<unknown> {
	const deadline = Date.now() + seconds * 1000;
	for (let call = args; ; ) {
		const result = await deps.forward(call, waitSeconds(call) * 1000 + TRANSPORT_MARGIN_MS, signal);
		if (!Array.isArray(result) || !result.every(isEntry)) return result;
		const entries = deps.claims.claimFromServer(result);
		const left = deadline - Date.now();
		if (entries.length > 0 || result.length === 0 || left <= 0) return entries;
		call = { ...args, after: Math.max(call.after ?? 0, ...result.map(entry => entry.id)), timeoutSeconds: Math.ceil(left / 1000) };
		const source = deps.source();
		if (source) return local(source, call, left, signal);
	}
}

/** Runs one `bus_wait`: in the ledger of the session's own stream, else at the server. */
export async function busWait(args: WaitArgs, deps: WaitDeps, signal?: AbortSignal): Promise<unknown> {
	const seconds = waitSeconds(args);
	const source = deps.source();
	return source ? local(source, args, seconds * 1000, signal) : forwarded(args, seconds, deps, signal);
}

/** The schema the model sees: the server's without the `after` cursor, since the model never sees an entry id. */
export function waitSchema(schema: JsonSchema): JsonSchema {
	const { after: _after, ...properties } = schema.properties ?? {};
	return { ...schema, properties };
}

/** The entries `bus_wait` found as the envelopes push delivery shows; no entries (a timeout) and other answers stay JSON. */
export function waitText(value: unknown, options?: EnvelopeOptions): string | undefined {
	if (!Array.isArray(value) || value.length === 0 || !value.every(isEntry)) return undefined;
	return value.map(entry => envelope(entry, options)).join("\n");
}

/** The server's `bus_wait` for a session without its own stream; it acks nothing. The entries it returns are marked by `reach`. */
export function serverWait(client: BusClient, getActive: () => ActiveCredentials | undefined, reach: SenderReach, notActive: () => Error): WaitDeps["forward"] {
	return async (args, timeoutMs, signal) => {
		const current = getActive();
		if (!current) throw notActive();
		const result = await client.callTool(current.url, current.token, WAIT_TOOL, { ...args }, { timeoutMs, signal });
		return Array.isArray(result) ? Promise.all(result.map((entry: Entry) => reach.mark(entry))) : result;
	};
}
