/** What only pi sessions need in the agent-bus-context block (`specs/pi-adapter/analysis.md` §4.3). */

const END_TURN = "Nothing to do? End your turn: bus entries start a turn by themselves.";

/**
 * The pi lines for an agent whose tools act in `space`. With `deferred` exposure the model has no bus tool, so the lines
 * name none: a companion extension gives it its own tools and words them itself (§6).
 */
export function piLines(space: string, exposure: "direct" | "deferred"): string[] {
	if (exposure === "deferred") return [END_TURN];
	return [`${END_TURN} Use bus_wait only to wait for a specific reply.`, `Every bus tool acts in space \`${space}\`.`, "Use the bus tools, not curl."];
}
