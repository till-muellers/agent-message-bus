/** What only pi sessions need in the agent-bus-context block (`specs/pi-adapter/analysis.md` §4.3). */

/** The pi lines for an agent whose tools act in `space`. */
export function piLines(space: string): string[] {
	return [
		"Nothing to do? End your turn: bus entries start a turn by themselves. Use bus_wait only to wait for a specific reply.",
		`Every bus tool acts in space \`${space}\`.`,
		"Use the bus tools, not curl.",
	];
}
