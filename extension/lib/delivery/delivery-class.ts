/**
 * How an inbox entry enters an omp session: the only place that knows omp's delivery mechanisms. The server's
 * delivery class and the phase of the session decide the mechanism (`docs/design/arch/client.md` §3.2).
 */
import type { DeliveryClass } from "../../pi/lib/bus/entry.ts";
import type { SessionPhase } from "../../pi/lib/delivery/delivery-class.ts";

/** How omp is told to deliver a message. */
export interface Mechanism {
	deliverAs: "steer" | "aside" | "nextTurn";
	triggerTurn: boolean;
}

/** The mechanism of every class in every phase. */
const MECHANISMS: Record<DeliveryClass, Record<SessionPhase, Mechanism>> = {
	interrupt: {
		"interactive-busy": { deliverAs: "steer", triggerTurn: false },
		"interactive-idle": { deliverAs: "steer", triggerTurn: true },
		"oneshot-busy": { deliverAs: "steer", triggerTurn: false },
		"oneshot-idle": { deliverAs: "nextTurn", triggerTurn: false },
	},
	queue: {
		"interactive-busy": { deliverAs: "aside", triggerTurn: false },
		"interactive-idle": { deliverAs: "aside", triggerTurn: false },
		"oneshot-busy": { deliverAs: "aside", triggerTurn: false },
		"oneshot-idle": { deliverAs: "nextTurn", triggerTurn: false },
	},
	deferred: {
		"interactive-busy": { deliverAs: "nextTurn", triggerTurn: false },
		"interactive-idle": { deliverAs: "nextTurn", triggerTurn: false },
		"oneshot-busy": { deliverAs: "nextTurn", triggerTurn: false },
		"oneshot-idle": { deliverAs: "nextTurn", triggerTurn: false },
	},
};

/** The mechanism a class gets in a phase. */
export function mechanismFor(cls: DeliveryClass, phase: SessionPhase): Mechanism {
	return MECHANISMS[cls][phase];
}
