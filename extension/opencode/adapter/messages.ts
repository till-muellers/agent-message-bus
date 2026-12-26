/**
 * Bus entries as messages of an opencode session. Each entry is one message with an id of its own: opencode keeps its
 * inbox across a restart and the bus server replays what was not acknowledged, and opencode takes a message id only
 * once, so an entry that comes again is not read twice. Several posts in one notice are therefore split, because after
 * a restart they can be grouped differently.
 */
import { createHash } from "node:crypto";
import { type BusConfig, type BusMessage, type Entry, envelopeOptions, EXTENSION_NAME, noticeMessage } from "../../client/index.ts";

export interface EntryMessage {
	entry: Entry;
	text: string;
	/** What the transcript shows. */
	description: string;
}

export function entryMessages(config: BusConfig, message: BusMessage): EntryMessage[] {
	const { entries } = message.details;
	return entries.map(entry => ({
		entry,
		text: entries.length === 1 ? message.content : noticeMessage([entry], envelopeOptions(config)).content,
		description: `Message bus: ${entry.type.replaceAll("_", " ")} from ${entry.from}`,
	}));
}

/**
 * The id of an entry's message in a session. An id opencode has used in one session is refused in another, so the
 * session is part of it. `createdAt` tells apart entries of a bus whose database was recreated, where the entry ids
 * start again; a replayed entry keeps it.
 */
export function messageId({ serverUrl, space, name }: BusConfig, sessionID: string, { id, createdAt }: Entry): string {
	const hash = createHash("sha256").update(JSON.stringify([serverUrl, space, name, sessionID, createdAt])).digest("hex");
	return `msg_bus${hash.slice(0, 16)}_${id}`;
}

/** What names the message in later model requests: opencode shows metadata to the hooks and not to the model. */
export const metadataOf = (messageId: string) => ({ [EXTENSION_NAME]: { messageId } });

/** The ids of the bus messages among the messages of a model request. */
export function messageIdsOf(messages: readonly { metadata?: Record<string, unknown> }[]): string[] {
	return messages.flatMap(({ metadata }) => (metadata?.[EXTENSION_NAME] as { messageId: string } | undefined)?.messageId ?? []);
}
