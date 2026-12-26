/** The package registers in pi what the released one of the baseline registered. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { baselinePath, registrations, SCENARIOS, type Scenario } from "./parity.ts";

const ENTRY = join(import.meta.dir, "..", "..", "extension", "pi", "dist", "index.js");

describe("what the pi package registers", () => {
	test.each(Object.keys(SCENARIOS) as Scenario[])("%s", async scenario => {
		const baseline = (await Bun.file(baselinePath(scenario)).json()) as { registers: unknown };
		expect(await registrations(ENTRY, scenario)).toEqual(baseline.registers as never);
	});
});
