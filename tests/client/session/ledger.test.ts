/** The ledger against the tools the server serves. */
import { describe, expect, test } from "bun:test";
import { LEDGER_TOOLS } from "../../../extension/client/session/ledger.ts";
import { SERVER_TOOLS } from "../../server-tools.ts";

const schemaOf = (name: string) => SERVER_TOOLS.find(tool => tool.name === name)?.inputSchema;

describe("the ledger and the server", () => {
	test("the server serves every tool of the ledger", () => {
		expect(LEDGER_TOOLS.filter(name => !schemaOf(name))).toEqual([]);
	});

	test("every tool that goes to the server takes the space the session fills in", () => {
		const forwarded = LEDGER_TOOLS.filter(name => name !== "bus_wait");
		expect(forwarded.filter(name => !schemaOf(name)?.required?.includes("space"))).toEqual([]);
	});

	test("the server's bus_wait takes what the local one forwards, and no space", () => {
		expect(Object.keys(schemaOf("bus_wait")?.properties ?? {}).sort()).toEqual(["after", "from", "threadId", "timeoutSeconds"]);
	});
});
