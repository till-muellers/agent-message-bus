/** The fallback variables are read once and leave the environment (`specs/pi-adapter/pi-config.feature` rule 3). */
import { describe, expect, test } from "bun:test";
import { consumeFallback } from "../../../extension/client/session/process-state.ts";

describe("consumeFallback", () => {
	test("it keeps AGENT_BUS_URL and AGENT_BUS_TOKEN and removes them, so commands the agent runs do not inherit them", () => {
		const env: NodeJS.ProcessEnv = { AGENT_BUS_URL: "https://bus.example.org", AGENT_BUS_TOKEN: "amb_m_example", PATH: "/bin" };
		expect(consumeFallback(env)).toEqual({ url: "https://bus.example.org", token: "amb_m_example" });
		expect(env).toEqual({ PATH: "/bin" });
	});

	test("unset or empty variables are no fallback", () => {
		expect(consumeFallback({ AGENT_BUS_URL: "" })).toEqual({});
	});
});
