/** The text of a delivered entry for a chat: the template of its kind, with the names the config gives. */
import { describe, expect, test } from "bun:test";
import { busMessage, noticeMessage } from "../../extension/pi/lib/render/details.ts";
import { renderText } from "../../extension/mcp/delivery-text.ts";
import { entry } from "../fakes.ts";

const CHAT = {
	text: { direct: "[✉️ Nachricht von {fromName}]\n{body}", topic: "[💬 {fromName} im Raum {topicName}]\n{body}", notice: "[📌 Hinweis]\n{envelope}" },
	participantNames: { kemal: "Kemal Yildiz" },
	topicNames: { "buero-yildiz": "Büro Yildiz" },
};

describe("renderText", () => {
	test("a direct and a topic message take their template, with the names the config gives", () => {
		expect(renderText(busMessage(entry(1, { from: "kemal", body: "Hallo" })), CHAT.text, CHAT)).toBe("[✉️ Nachricht von Kemal Yildiz]\nHallo");
		const room = busMessage(entry(2, { from: "kemal", type: "topic_message", topic: "buero-yildiz", body: "Moin" }));
		expect(renderText(room, CHAT.text, CHAT)).toBe("[💬 Kemal Yildiz im Raum Büro Yildiz]\nMoin");
	});

	test("a sender or topic without a configured name goes by its bus name", () => {
		const room = busMessage(entry(3, { from: "lead", type: "topic_message", topic: "lab", body: "x" }));
		expect(renderText(room, CHAT.text, CHAT)).toBe("[💬 lead im Raum lab]\nx");
	});

	test("a closed topic and thread posts are notices that carry the envelope", () => {
		const closed = busMessage(entry(4, { from: "kemal", type: "topic_closed", topic: "buero-yildiz" }));
		expect(renderText(closed, CHAT.text, CHAT)).toBe(`[📌 Hinweis]\n${closed.content}`);
		const posts = noticeMessage([entry(5, { type: "thread_post", threadId: 9 }), entry(6, { type: "thread_post", threadId: 9 })]);
		expect(renderText(posts, CHAT.text, CHAT)).toBe(`[📌 Hinweis]\n${posts.content}`);
	});

	test("a body that looks like a placeholder stays as written", () => {
		expect(renderText(busMessage(entry(7, { from: "kemal", body: "{fromName} {envelope}" })), CHAT.text, CHAT)).toBe("[✉️ Nachricht von Kemal Yildiz]\n{fromName} {envelope}");
	});
});
