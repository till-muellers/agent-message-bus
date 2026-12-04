/** pi's mechanism table (`specs/pi-adapter/analysis.md` §4.2, `pi-delivery.feature` rule 2). */
import { describe, expect, test } from "bun:test";
import { type PiMechanism, piMechanism } from "../../../extension/pi/adapter/mechanisms.ts";
import type { SessionPhase } from "../../../extension/pi/lib/delivery/delivery-class.ts";

const PHASES: SessionPhase[] = ["interactive-busy", "interactive-idle", "oneshot-busy", "oneshot-idle"];

describe("the pi mechanism table", () => {
	test("interrupt and queue steer and wake interactively, steer a busy one-shot run, wait in an idle one; deferred waits", () => {
		const table = Object.fromEntries((["interrupt", "queue", "deferred"] as const).map(cls => [cls, PHASES.map(phase => piMechanism(cls, phase))]));
		const steerOrWake: PiMechanism = { deliverAs: "steer", triggerTurn: true };
		const steer: PiMechanism = { deliverAs: "steer", triggerTurn: false };
		const nextTurn: PiMechanism = { deliverAs: "nextTurn", triggerTurn: false };
		expect(table).toEqual({
			interrupt: [steerOrWake, steerOrWake, steer, nextTurn],
			queue: [steerOrWake, steerOrWake, steer, nextTurn],
			deferred: [nextTurn, nextTurn, nextTurn, nextTurn],
		});
	});
});
