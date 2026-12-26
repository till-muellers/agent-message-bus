/** What a session needs in the agent-bus-context block when bus entries start its turns. */

const END_TURN = "Nothing to do? End your turn: bus entries start a turn by themselves.";

/**
 * The lines for an agent whose tools act in `space`. With `deferred` exposure the model has no bus tool, so the lines
 * name none: whatever wraps the bus tools gives it its own and words them itself.
 */
export function turnLines(space: string, exposure: "direct" | "deferred"): string[] {
	if (exposure === "deferred") return [END_TURN];
	return [`${END_TURN} Use bus_wait only to wait for a specific reply.`, `Every bus tool acts in space \`${space}\`.`, "Use the bus tools, not curl."];
}
