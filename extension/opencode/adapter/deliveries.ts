/**
 * The entries on their way to the model. An entry is acknowledged once a model request has carried its message and is
 * kept until then, because its message can end up where no request comes for it: in a chat the user has left, or
 * nowhere, when opencode refused it. The next prompt of the agent's own session brings along what it does not have yet.
 */
import type { Context } from "@opencode/plugin/promise/plugin";
import { type BusConfig, type BusMessage, errorMessage } from "../../client/index.ts";
import type { InOrder } from "./in-order.ts";
import { type EntryMessage, entryMessages, messageId, metadataOf } from "./messages.ts";
import type { BusRpc } from "./rpc.ts";

export interface DeliveriesDeps {
	ctx: Context;
	config: BusConfig;
	/** The agent's own session, which is known before the first entry comes. */
	session(): string;
	rpc: BusRpc;
	inOrder: InOrder;
	/** The model has read these entries. */
	consume(entryIds: readonly number[]): void;
	/** An entry opencode refused; the next prompt tries again. */
	refused(message: string): void;
}

export interface Deliveries {
	/** Puts the entries of a bus message into the own session; `resume` starts a run when it is idle. */
	add(message: BusMessage, resume: boolean, deliverAs: string): void;
	/** The own session is about to get a prompt: resolves once it has every entry that is not read yet. */
	prompted(): Promise<void>;
	/** A model request carried these messages; `sessionID` when it was a model call of that session, not a summary. */
	carried(messageIds: readonly string[], sessionID?: string): void;
}

/** An entry no model request has carried yet. */
interface Unread extends EntryMessage {
	deliverAs: string;
	/** The session it was last put into; undefined after opencode refused it. */
	session?: string;
	/** The ids of its messages, one for each session it was put into. */
	messageIds: Set<string>;
	/** The session that already had its message, from an earlier setup or process of this plugin. */
	knownTo?: string;
	/** Other plugins have heard of it. */
	published: boolean;
}

export function createDeliveries({ ctx, config, session, rpc, inOrder, consume, refused }: DeliveriesDeps): Deliveries {
	const unread = new Map<number, Unread>();
	const carried = new Set<string>();

	function read(items: readonly Unread[]): void {
		for (const { entry } of items) unread.delete(entry.id);
		if (items.length > 0) consume(items.map(({ entry }) => entry.id));
	}

	async function admit(item: Unread, sessionID: string, id: string, resume: boolean): Promise<void> {
		const { entry, text, description, deliverAs } = item;
		const asked = Date.now();
		const { time } = await ctx.session.synthetic({ sessionID, id, text, description, metadata: metadataOf(id), resume });
		// For a message it already has, opencode returns the earlier one and starts nothing.
		if (time.created < asked) item.knownTo = sessionID;
		else if (!item.published) {
			item.published = true;
			await rpc.entry(entry, deliverAs);
		}
	}

	function put(item: Unread, resume: boolean): void {
		const sessionID = session();
		const id = messageId(config, sessionID, item.entry);
		item.session = sessionID;
		item.messageIds.add(id);
		// After a restart the model can read an entry from opencode's own inbox before the bus sends it again.
		if (carried.has(id)) return read([item]);
		inOrder.add(
			async () => {
				// Meanwhile it can have been read, or the own session can be another one, which gets it instead.
				if (unread.has(item.entry.id) && item.session === sessionID) await admit(item, sessionID, id, resume);
			},
			error => {
				if (item.session === sessionID) item.session = undefined;
				refused(`entry ${item.entry.id}: ${errorMessage(error)}`);
			},
		);
	}

	return {
		add(message, resume, deliverAs) {
			for (const each of entryMessages(config, message)) {
				const item: Unread = { ...each, deliverAs, messageIds: new Set(), published: false };
				unread.set(each.entry.id, item);
				put(item, resume);
			}
		},
		async prompted() {
			const missing = [...unread.values()].filter(item => item.session !== session());
			if (missing.length === 0) return;
			// The prompt starts the run.
			for (const item of missing) put(item, false);
			await inOrder.settled();
		},
		carried(messageIds, sessionID) {
			for (const id of messageIds) carried.add(id);
			// A session puts everything that waits into its history before a model call. A message it already had is
			// therefore in this request or was in an earlier one, also when a compaction has since taken it away.
			read([...unread.values()].filter(item => (sessionID !== undefined && item.knownTo === sessionID) || messageIds.some(id => item.messageIds.has(id))));
		},
	};
}
