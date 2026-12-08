/**
 * JSON-RPC 2.0 over newline-delimited JSON, the MCP stdio transport: one message per line in, one answer per line out.
 * Requests are answered as they finish, so a slow tool call never holds up a ping; notifications are never answered.
 */

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** An error the answer carries with its JSON-RPC code. */
export class RpcError extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
		this.name = "RpcError";
	}
}

/** Answers one method; its result is the answer's `result`, an `RpcError` its `error`. */
export type Handler = (method: string, params: unknown) => Promise<unknown>;

type Id = string | number | null;

interface Request {
	method: string;
	params?: unknown;
	/** Absent on a notification. */
	id?: Id;
}

function isRequest(message: unknown): message is Request {
	return typeof message === "object" && message !== null && "method" in message && typeof message.method === "string";
}

/** The id of a message that is no request, when it has one: a client's answer has one and needs no answer itself. */
function idOf(message: unknown): Id | undefined {
	if (typeof message !== "object" || message === null || Array.isArray(message)) return null;
	if ("result" in message || "error" in message) return undefined;
	return "id" in message && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null;
}

const errorLine = (id: Id, code: number, message: string): string => JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });

/** Runs one request and writes its answer; a notification is run and never answered. */
async function answer(request: Request, write: (line: string) => void, handle: Handler): Promise<void> {
	const id = request.id;
	try {
		const result = await handle(request.method, request.params);
		if (id !== undefined) write(JSON.stringify({ jsonrpc: "2.0", id, result: result ?? {} }));
	} catch (error) {
		if (id === undefined) return;
		if (error instanceof RpcError) write(errorLine(id, error.code, error.message));
		else write(errorLine(id, INTERNAL_ERROR, error instanceof Error ? error.message : String(error)));
	}
}

/** Reads one line: a request is run, anything else answered at once (or ignored when it is a client's answer). */
function dispatch(line: string, write: (line: string) => void, handle: Handler): Promise<void> | undefined {
	let message: unknown;
	try {
		message = JSON.parse(line);
	} catch {
		write(errorLine(null, PARSE_ERROR, "parse error"));
		return undefined;
	}
	if (isRequest(message)) return answer(message, write, handle);
	const id = idOf(message);
	if (id !== undefined) write(errorLine(id, INVALID_REQUEST, "invalid request"));
	return undefined;
}

/** Serves `lines` until they end, then waits for the answers still running. */
export async function serveJsonRpc(lines: AsyncIterable<string>, write: (line: string) => void, handle: Handler): Promise<void> {
	const running = new Set<Promise<void>>();
	for await (const line of lines) {
		if (line.trim() === "") continue;
		const pending = dispatch(line, write, handle);
		if (!pending) continue;
		running.add(pending);
		void pending.finally(() => running.delete(pending));
	}
	await Promise.all(running);
}
