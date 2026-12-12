/**
 * The text of a delivered entry for a chat: the configured template of its kind (direct, topic or notice) with the
 * sender, the topic and the message filled in. The sender comes from the bus, never from the body, and nothing in the
 * body is filled in, so a template's fixed marker tells a bus message from what a person typed into the same chat.
 */
import type { BusMessage } from "../pi/lib/render/details.ts";
import { labelOf } from "../pi/lib/render/entry-label.ts";

/** One template per kind of entry; `{from}`, `{fromName}`, `{topic}`, `{topicName}`, `{body}`, `{envelope}` are filled in. */
export interface TextTemplates {
	/** A direct message. */
	direct: string;
	/** A message on a topic. */
	topic: string;
	/** Anything else: a closed topic, thread posts, a type a newer server added. */
	notice: string;
}

/** The names `{fromName}` and `{topicName}` show; a bus name not listed shows as it is. */
export interface ChatNames {
	participantNames?: Record<string, string>;
	topicNames?: Record<string, string>;
}

const TEMPLATE_PLACEHOLDER = /\{(from|fromName|topic|topicName|body|envelope)\}/g;

/** The message rendered for a chat: the template of its kind with the entry's sender, topic and text filled in. */
export function renderText(message: BusMessage, templates: TextTemplates, names: ChatNames): string {
	const [first] = message.details.entries;
	const { about, ended } = labelOf(first);
	const kind: keyof TextTemplates = ended ? "notice" : about === "direct" ? "direct" : about === "topic" ? "topic" : "notice";
	const topic = first.topic ?? "";
	const values: Record<string, string> = {
		from: first.from,
		fromName: names.participantNames?.[first.from] ?? first.from,
		topic,
		topicName: names.topicNames?.[topic] ?? topic,
		body: first.body ?? "",
		envelope: message.content,
	};
	return templates[kind].replace(TEMPLATE_PLACEHOLDER, (_match, name: string) => values[name]);
}
