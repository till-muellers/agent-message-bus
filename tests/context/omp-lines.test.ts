/** The omp lines of the agent-bus-context block (`guidance/session-context.feature`). */
import { describe, expect, test } from "bun:test";
import { OMP_LINES } from "../../extension/lib/context/omp-lines.ts";

describe("the omp lines", () => {
	test("they cover idling, the topic tools and tokens", () => {
		const text = OMP_LINES.join("\n").toLowerCase();
		for (const topic of ["end your turn", "bus_wait", "bus_subscribe_topic {space, topic}", "tool search", "shell"]) expect(text).toContain(topic);
	});
});
