import { describe, expect, test } from "bun:test";
import { noticeMessage } from "../../../extension/client/render/details.ts";
import type { BusConfig } from "../../../extension/client/session/config.ts";
import { entryMessages, messageId, messageIdsOf, metadataOf } from "../../../extension/opencode/adapter/messages.ts";
import { entry } from "../../fakes.ts";

const CONFIG: BusConfig = { serverUrl: "http://bus.test", space: "demo", name: "worker-1", token: "t", tools: [], exposure: "direct", guide: "server", replyHints: true, staleTopicMessages: "deliver" };
const post = (id: number) => entry(id, { type: "thread_post", blackboard: "plans", threadId: 7, threadTitle: "schema", postId: id, body: `post ${id}` });

describe("entryMessages", () => {
	test("the posts of one notice become one message each, each complete with its hint", () => {
		const messages = entryMessages(CONFIG, noticeMessage([post(1), post(2)], { spaceInHints: false }));
		expect(messages.map(message => message.text)).toEqual([1, 2].map(id => noticeMessage([post(id)], { spaceInHints: false }).content));
		expect(messages.map(message => message.entry.id)).toEqual([1, 2]);
	});
});

describe("messageId", () => {
	test("an entry of a recreated bus database, whose ids start again, gets an id of its own", () => {
		const idAt = (createdAt: string) => messageId(CONFIG, "ses_1", { ...post(1), createdAt });
		expect(idAt("2026-11-08T10:00:00Z")).toBe(idAt("2026-11-08T10:00:00Z"));
		expect(idAt("2026-12-01T10:00:00Z")).not.toBe(idAt("2026-11-08T10:00:00Z"));
	});

	test("the id depends on the entry, the session and the connection, and on nothing else", () => {
		const idOf = (config: BusConfig, sessionID: string, id: number) => messageId(config, sessionID, post(id));
		const id = idOf(CONFIG, "ses_1", 1);
		expect(id).toMatch(/^msg_bus[0-9a-f]{16}_1$/);
		expect(idOf({ ...CONFIG, token: "renewed", replyHints: false }, "ses_1", 1)).toBe(id);
		const others = [idOf(CONFIG, "ses_1", 2), idOf(CONFIG, "ses_2", 1), idOf({ ...CONFIG, name: "worker-2" }, "ses_1", 1), idOf({ ...CONFIG, space: "other" }, "ses_1", 1), idOf({ ...CONFIG, serverUrl: "http://other" }, "ses_1", 1)];
		expect(new Set([id, ...others]).size).toBe(6);
	});
});

test("messageIdsOf finds the plugin's own messages only", () => {
	expect(messageIdsOf([{}, { metadata: { source: "automation" } }, { metadata: metadataOf("msg_bus1_3") }])).toEqual(["msg_bus1_3"]);
});
