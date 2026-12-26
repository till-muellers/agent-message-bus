/** What the bare `/agent-message-bus` shows: the effective settings and the connection state, never the token. */
import { type ConfigResult, EXTENSION_NAME } from "../../client/index.ts";

export function describeSettings(result: ConfigResult, status: string | undefined): string {
	if (result.kind === "absent") return `${EXTENSION_NAME}: not configured (no "${EXTENSION_NAME}" key in settings.json, no AGENT_BUS_URL or AGENT_BUS_TOKEN)`;
	if (result.kind === "invalid") return [`${EXTENSION_NAME}: inactive, the settings have problems:`, ...result.problems].join("\n");
	const shown = { ...result.config, token: result.config.token ? "<set>" : "<unset>" };
	return [`${EXTENSION_NAME}: ${status ?? "not started"}`, JSON.stringify(shown, null, 2)].join("\n");
}
