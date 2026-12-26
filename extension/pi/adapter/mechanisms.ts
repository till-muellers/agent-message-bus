/**
 * How an inbox entry enters a pi session (`specs/pi-adapter/analysis.md` §4.2): the only place that knows pi's delivery
 * modes. pi has no aside: `steer` with `triggerTurn` steers a busy session and starts a run in an idle one, decided by
 * pi's own state at the call, so interactive sessions need no idle check. One-shot modes never start a run.
 */
import type { DeliveryClass } from "../../client/bus/entry.ts";
import type { SessionPhase } from "../../client/delivery/delivery-class.ts";

/** The options `pi.sendMessage` takes. */
export interface PiMechanism {
	deliverAs: "steer" | "nextTurn";
	triggerTurn: boolean;
}

const STEER_OR_WAKE: PiMechanism = { deliverAs: "steer", triggerTurn: true };
const STEER: PiMechanism = { deliverAs: "steer", triggerTurn: false };
const NEXT_TURN: PiMechanism = { deliverAs: "nextTurn", triggerTurn: false };

/** `interrupt` and `queue` differ only in the envelope's CRITICAL mark. */
const URGENT: Record<SessionPhase, PiMechanism> = {
	"interactive-busy": STEER_OR_WAKE,
	"interactive-idle": STEER_OR_WAKE,
	"oneshot-busy": STEER,
	"oneshot-idle": NEXT_TURN,
};

/** The mechanism a class gets in a phase. */
export function piMechanism(cls: DeliveryClass, phase: SessionPhase): PiMechanism {
	return cls === "deferred" ? NEXT_TURN : URGENT[phase];
}
