/** The delivery command: an incoming message handed to a configured program, its body on stdin. */
import { describe, expect, test } from "bun:test";
import type { RunOptions } from "../../extension/pi/lib/process/runner.ts";
import { busMessage } from "../../extension/pi/lib/render/details.ts";
import { commandDelivery, subjectOf } from "../../extension/mcp/delivery-command.ts";
import { entry } from "../fakes.ts";

interface Ran {
	command: string;
	args: string[];
	options: RunOptions | undefined;
}

function fakeRunner(code = 0, stderr = "") {
	const ran: Ran[] = [];
	return {
		ran,
		run: async (command: string, args: string[], options?: RunOptions) => {
			ran.push({ command, args, options });
			return { code, stdout: "", stderr };
		},
	};
}

const DELIVERY = {
	command: "${ORCA}",
	args: ["send", "--to", "orca_session_id:${SESSION}", "--subject", "{subject}", "--from", "{from}", "--topic", "{topic}", "--id", "{messageId}", "{space}", "{unknown}"],
	stdin: "body" as const,
};
const ENV = { ORCA: "orca.exe", SESSION: "s-1" };

const CHAT = {
	text: { direct: "[✉️ Nachricht von {fromName}]\n{body}", topic: "[💬 {fromName} im Raum {topicName}]\n{body}", notice: "[📌 Hinweis]\n{envelope}" },
	participantNames: { kemal: "Kemal Yildiz" },
	topicNames: { "buero-yildiz": "Büro Yildiz" },
};

describe("commandDelivery", () => {
	test("runs the command with the placeholders filled in and the envelope on stdin", async () => {
		const { ran, run } = fakeRunner();
		const message = busMessage(entry(12, { from: "lead" }), { spaceInHints: false });
		await commandDelivery(DELIVERY, ENV, run)(message);
		expect(ran).toHaveLength(1);
		expect(ran[0].command).toBe("orca.exe");
		expect(ran[0].args).toEqual(["send", "--to", "orca_session_id:s-1", "--subject", "Bus: message from lead", "--from", "lead", "--topic", "", "--id", "12", "demo", "{unknown}"]);
		expect(ran[0].options?.input).toBe(message.content);
		expect(ran[0].options?.input).toStartWith("<agent-bus-entry");
		expect(ran[0].options?.timeoutMs).toBeGreaterThan(0);
	});

	test("without stdin the body is not piped", async () => {
		const { ran, run } = fakeRunner();
		await commandDelivery({ command: "notify", args: ["{subject}"] }, {}, run)(busMessage(entry(1)));
		expect(ran[0].options?.input).toBeUndefined();
	});

	test("{text} puts the rendered entry into an argument, stdin text pipes it", async () => {
		const { ran, run } = fakeRunner();
		const message = busMessage(entry(5, { from: "kemal", body: "Hast du kurz Zeit?" }));
		await commandDelivery({ command: "orca", args: ["agent", "send", "orca_session_id:${SESSION}", "{text}"], ...CHAT }, ENV, run)(message);
		await commandDelivery({ command: "orca", args: [], stdin: "text", ...CHAT }, ENV, run)(message);
		expect(ran[0].args).toEqual(["agent", "send", "orca_session_id:s-1", "[✉️ Nachricht von Kemal Yildiz]\nHast du kurz Zeit?"]);
		expect(ran[1].options?.input).toBe("[✉️ Nachricht von Kemal Yildiz]\nHast du kurz Zeit?");
	});

	test("a non-zero exit rejects with the code and the command's stderr", async () => {
		const { run } = fakeRunner(3, "no such session\n");
		await expect(commandDelivery(DELIVERY, ENV, run)(busMessage(entry(1)))).rejects.toThrow("delivery command exited with 3: no such session");
	});
});

describe("subjectOf", () => {
	test("names the sender, and the topic of a topic message", () => {
		expect(subjectOf(entry(1, { from: "lead" }))).toBe("Bus: message from lead");
		expect(subjectOf(entry(1, { from: "lead", type: "topic_message", topic: "all" }))).toBe("Bus: message from lead on #all");
	});

	test("anything else is a notice", () => {
		expect(subjectOf(entry(1, { from: "lead", type: "topic_closed", topic: "x" }))).toBe("Bus: notice from lead");
		expect(subjectOf(entry(1, { from: "lead", type: "thread_post", threadId: 2 }))).toBe("Bus: notice from lead");
	});
});
