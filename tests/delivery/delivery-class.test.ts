/** omp's mechanism table: how each delivery class enters an omp session in each phase (`client.md` §3.2). */
import { describe, expect, test } from "bun:test";
import type { SessionPhase } from "../../extension/pi/lib/delivery/delivery-class.ts";
import { mechanismFor } from "../../extension/lib/delivery/delivery-class.ts";

const PHASES: SessionPhase[] = ["interactive-busy", "interactive-idle", "oneshot-busy", "oneshot-idle"];

describe("the mechanism table", () => {
	test("every class in every phase has the mechanism of the design's table", () => {
		const table = Object.fromEntries(
			(["interrupt", "queue", "deferred"] as const).map(cls => [cls, PHASES.map(phase => mechanismFor(cls, phase))]),
		);
		expect(table).toEqual({
			interrupt: [
				{ deliverAs: "steer", triggerTurn: false },
				{ deliverAs: "steer", triggerTurn: true },
				{ deliverAs: "steer", triggerTurn: false },
				{ deliverAs: "nextTurn", triggerTurn: false },
			],
			queue: [
				{ deliverAs: "aside", triggerTurn: false },
				{ deliverAs: "aside", triggerTurn: false },
				{ deliverAs: "aside", triggerTurn: false },
				{ deliverAs: "nextTurn", triggerTurn: false },
			],
			deferred: [
				{ deliverAs: "nextTurn", triggerTurn: false },
				{ deliverAs: "nextTurn", triggerTurn: false },
				{ deliverAs: "nextTurn", triggerTurn: false },
				{ deliverAs: "nextTurn", triggerTurn: false },
			],
		});
	});
});
