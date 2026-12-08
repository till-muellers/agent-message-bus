/**
 * The start of a bus connection, whatever host runs it (`specs/pi-adapter/analysis.md` §2.1, §4.1): the server's protocol, then `bus_whoami`,
 * which must name the configured agent in the configured space, then the server's tool list. A server that does not
 * answer one of them is retried with the inbox backoff (1 s doubling to 30 s) until it answers or the runtime ends; a
 * refusal ends the start for good.
 */
import type { BusClient, FetchLike, RemoteTool } from "../bus/client.ts";
import { probeProtocol } from "../bus/health.ts";
import { isRejected } from "../delivery/inbox-loop.ts";
import { tooOld } from "../version/server-protocol.ts";

/** The agent's role in its space: only leaders and admins may send critical messages. */
export type SpaceRole = "admin" | "leader" | "member";

/** What the start checks: the server, and the identity its token must have in the one space it works in. */
export interface StartConfig {
	serverUrl: string;
	token: string;
	name: string;
	space: string;
}

export type StartOutcome = { kind: "connected"; role: SpaceRole; tools: RemoteTool[] } | { kind: "refused"; notice: string } | { kind: "aborted" };

/** The identity check alone: the role, or why the configured identity is refused. */
export type IdentityOutcome = { kind: "confirmed"; role: SpaceRole } | { kind: "refused"; notice: string };

export interface StartDeps {
	client: BusClient;
	fetchFn: FetchLike;
	sleep(ms: number, signal: AbortSignal): Promise<void>;
	signal: AbortSignal;
}

const INITIAL_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;

export const TOKEN_REJECTED = "token rejected";

interface Who {
	name: string;
	spaces: { name: string; role: SpaceRole }[];
}

function isWho(value: unknown): value is Who {
	const who = value as Partial<Who> | null;
	return typeof who?.name === "string" && Array.isArray(who.spaces);
}

/** The configured identity checked against `bus_whoami`: the agent's role in the space, or why it is refused. */
export function checkIdentity(config: StartConfig, who: unknown): IdentityOutcome {
	if (!isWho(who)) return { kind: "refused", notice: "bus_whoami: unexpected result" };
	if (who.name !== config.name) return { kind: "refused", notice: `the token belongs to "${who.name}", not to the configured name "${config.name}"` };
	const space = who.spaces.find(entry => entry.name === config.space);
	if (!space) return { kind: "refused", notice: `"${who.name}" is not in the configured space "${config.space}"` };
	return { kind: "confirmed", role: space.role };
}

/** One try: the outcome, or "retry" when the server did not answer. */
async function attempt(config: StartConfig, deps: StartDeps): Promise<StartOutcome | "retry"> {
	let protocol: number | undefined;
	try {
		protocol = await probeProtocol(deps.fetchFn, config.serverUrl);
	} catch {
		return "retry";
	}
	const refusal = tooOld(protocol, config.serverUrl);
	if (refusal) return { kind: "refused", notice: refusal };
	try {
		const identity = checkIdentity(config, await deps.client.callTool(config.serverUrl, config.token, "bus_whoami", {}));
		if (identity.kind === "refused") return identity;
		return { kind: "connected", role: identity.role, tools: await deps.client.listTools(config.serverUrl, config.token) };
	} catch (error) {
		return isRejected(error) ? { kind: "refused", notice: TOKEN_REJECTED } : "retry";
	}
}

/** Tries until the server answers, the start is refused or `deps.signal` aborts. */
export async function startRuntime(config: StartConfig, deps: StartDeps): Promise<StartOutcome> {
	for (let delay = INITIAL_DELAY_MS; !deps.signal.aborted; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
		const outcome = await attempt(config, deps);
		if (deps.signal.aborted) break;
		if (outcome !== "retry") return outcome;
		await deps.sleep(delay, deps.signal);
	}
	return { kind: "aborted" };
}
