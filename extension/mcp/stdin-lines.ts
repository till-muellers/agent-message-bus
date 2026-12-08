/**
 * The client's messages: the lines of the server's stdin. readline emits a line as soon as the stream brings it and
 * drops it when nobody listens; its async iterator only buffers from the moment it is created. The server reads its
 * config before it takes the first line, and a client writes `initialize` right after the spawn, so the iterator is
 * created here, at once, before the stream can flow.
 */
import { createInterface } from "node:readline";

/** The lines of `input`, each kept until it is read. */
export function inputLines(input: NodeJS.ReadableStream): AsyncIterable<string> {
	const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })[Symbol.asyncIterator]();
	return { [Symbol.asyncIterator]: () => lines };
}
