/** HTTP client for the agent-message-bus web API (`/v1/tools`, `/v1/inbox/stream`, `/v1/invites/accept`, `/v1/guide`). */
import type { JsonSchema } from "./json-schema.ts";

export interface FetchInit {
	method: string;
	headers: Record<string, string>;
	body?: string;
	signal?: AbortSignal;
	/** Bun's socket idle timer in ms (not in the Fetch standard); a long wait sends nothing until it answers. */
	timeout?: number;
}

export type FetchLike = (url: string, init: FetchInit) => Promise<Response>;

/** A server error: `code` is the server's error kind (`invalid`, `unauthenticated`, `forbidden`, …). */
export class BusError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "BusError";
	}
}

export interface RemoteTool {
	name: string;
	description: string;
	inputSchema: JsonSchema;
}

/** What redeeming an invite code yields: the member's name, its space and its member token. */
export interface AcceptedInvite {
	name: string;
	space: string;
	token: string;
}

/** How long a tool call may take: `signal` cancels it, `timeoutMs` bounds the transport. */
export interface CallOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
}

export interface BusClient {
	listTools(url: string, token: string): Promise<RemoteTool[]>;
	callTool(url: string, token: string, name: string, args: Record<string, unknown>, options?: CallOptions): Promise<unknown>;
	openStream(url: string, token: string, signal: AbortSignal): Promise<Response>;
	/** Redeems a single-use invite code (sent as the bearer) for a member token. */
	acceptInvite(url: string, code: string): Promise<AcceptedInvite>;
	/** The server's agent guide (markdown, `contracts.md` §7.1). */
	fetchGuide(url: string, token: string): Promise<string>;
}

async function toBusError(response: Response): Promise<BusError> {
	const text = await response.text().catch(() => "");
	try {
		const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
		if (typeof parsed.error?.code === "string" && typeof parsed.error.message === "string")
			return new BusError(parsed.error.code, parsed.error.message);
	} catch {
		// Not a JSON error body; fall through.
	}
	return new BusError(`http_${response.status}`, text || response.statusText || `HTTP ${response.status}`);
}

function toAcceptedInvite(body: unknown): AcceptedInvite {
	const { name, space, token } = (body ?? {}) as Partial<Record<keyof AcceptedInvite, unknown>>;
	if (typeof name !== "string" || typeof space !== "string" || typeof token !== "string")
		throw new BusError("invalid_response", "accept: response has no token");
	return { name, space, token };
}

/** The signal a call runs under: the caller's, the transport timeout's, both or none. */
function callSignal({ signal, timeoutMs }: CallOptions): AbortSignal | undefined {
	const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
	if (signal && timeout) return AbortSignal.any([signal, timeout]);
	return signal ?? timeout;
}

export function createClient(fetchFn: FetchLike = fetch): BusClient {
	async function request(url: string, init: FetchInit): Promise<Response> {
		const response = await fetchFn(url, init);
		if (!response.ok) throw await toBusError(response);
		return response;
	}
	const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
	return {
		async listTools(url, token) {
			const response = await request(`${url}/v1/tools`, { method: "GET", headers: auth(token) });
			return (await response.json()) as RemoteTool[];
		},
		async callTool(url, token, name, args, options = {}) {
			const response = await request(`${url}/v1/tools/${encodeURIComponent(name)}`, {
				method: "POST",
				headers: { ...auth(token), "Content-Type": "application/json" },
				body: JSON.stringify(args),
				signal: callSignal(options),
				timeout: options.timeoutMs,
			});
			const body: unknown = await response.json();
			if (!body || typeof body !== "object" || !("result" in body)) throw new BusError("invalid_response", `${name}: response has no result`);
			return body.result;
		},
		openStream(url, token, signal) {
			return request(`${url}/v1/inbox/stream`, { method: "GET", headers: { ...auth(token), Accept: "text/event-stream" }, signal });
		},
		async acceptInvite(url, code) {
			const response = await request(`${url}/v1/invites/accept`, { method: "POST", headers: auth(code) });
			return toAcceptedInvite(await response.json());
		},
		async fetchGuide(url, token) {
			const response = await request(`${url}/v1/guide`, { method: "GET", headers: auth(token) });
			return response.text();
		},
	};
}
