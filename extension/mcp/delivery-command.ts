/**
 * The delivery command: how an incoming entry reaches the agent. A configured program runs once per message, its
 * arguments filled in from the environment (`${NAME}`) and the entry (`{subject}`, `{from}`, `{topic}`, `{messageId}`,
 * `{space}`, `{text}`), with the envelope or the text on stdin when `stdin` says so. `{text}` is the entry rendered
 * through the configured text templates, for a command that puts it into a chat as typed input. Exit code 0 means
 * delivered; anything else is a failure the deliverer retries. No shell is involved, so no value is ever interpreted.
 */
import type { Entry } from "../pi/lib/bus/entry.ts";
import type { Runner } from "../pi/lib/process/runner.ts";
import type { BusMessage } from "../pi/lib/render/details.ts";
import { labelOf } from "../pi/lib/render/entry-label.ts";
import { type ChatNames, renderText, type TextTemplates } from "./delivery-text.ts";

export interface DeliveryConfig extends ChatNames {
	command: string;
	args: string[];
	/** `body`: the entry's envelope is piped to the command's stdin; `text`: the rendered text is. */
	stdin?: "body" | "text";
	/** How `{text}` renders an entry; required when `{text}` or `stdin: "text"` is used. */
	text?: TextTemplates;
}

/** A delivery command that does not exit within this time has failed. */
const DELIVERY_TIMEOUT_MS = 60_000;

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{(subject|from|topic|messageId|space|text)\}/g;

/** What the `{…}` placeholders of the arguments stand for. */
interface Fields {
	subject: string;
	from: string;
	topic: string;
	messageId: string;
	space: string;
	text: string;
}

/** The subject of the message of an entry: who sent it, and on which topic. */
export function subjectOf(entry: Entry): string {
	const { about, ended } = labelOf(entry);
	if (ended || (about !== "direct" && about !== "topic")) return `Bus: notice from ${entry.from}`;
	return about === "topic" ? `Bus: message from ${entry.from} on #${entry.topic}` : `Bus: message from ${entry.from}`;
}

/** Whether the delivery needs its text templates: an argument or the command names `{text}`, or stdin carries it. */
export function usesText(delivery: Pick<DeliveryConfig, "command" | "args" | "stdin">): boolean {
	return delivery.stdin === "text" || [delivery.command, ...delivery.args].some(text => text.includes("{text}"));
}

/** The environment variables the delivery names that are unset or empty. */
export function missingEnv(delivery: DeliveryConfig, env: NodeJS.ProcessEnv): string[] {
	const names = [delivery.command, ...delivery.args].flatMap(text => [...text.matchAll(PLACEHOLDER)].flatMap(match => (match[1] ? [match[1]] : [])));
	return [...new Set(names)].filter(name => !env[name]);
}

function fill(text: string, env: NodeJS.ProcessEnv, fields: Fields): string {
	return text.replace(PLACEHOLDER, (_match, variable: string | undefined, field: keyof Fields | undefined) => (variable ? (env[variable] ?? "") : fields[field ?? "subject"]));
}

function fieldsOf(message: BusMessage, delivery: DeliveryConfig): Fields {
	const [first] = message.details.entries;
	return {
		subject: subjectOf(first),
		from: first.from,
		topic: first.topic ?? "",
		messageId: message.details.entryIds.join(","),
		space: first.space,
		text: delivery.text && usesText(delivery) ? renderText(message, delivery.text, delivery) : "",
	};
}

/** Sends one message by running the configured command; rejects when it does not exit with 0. */
export function commandDelivery(delivery: DeliveryConfig, env: NodeJS.ProcessEnv, run: Runner): (message: BusMessage) => Promise<void> {
	return async message => {
		const fields = fieldsOf(message, delivery);
		const args = delivery.args.map(arg => fill(arg, env, fields));
		const input = delivery.stdin === "body" ? message.content : delivery.stdin === "text" ? fields.text : undefined;
		const result = await run(fill(delivery.command, env, fields), args, { input, timeoutMs: DELIVERY_TIMEOUT_MS });
		if (result.code !== 0) throw new Error(`delivery command exited with ${result.code}: ${result.stderr.trim()}`);
	};
}
