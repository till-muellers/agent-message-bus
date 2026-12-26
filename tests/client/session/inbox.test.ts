/** The forwarded bus_wait in slices short enough for an idle HTTP connection (`specs/pi-adapter/analysis.md` §3.4). */
import { describe, expect, test } from "bun:test";
import { slicedForward } from "../../../extension/client/session/inbox.ts";
import type { WaitArgs } from "../../../extension/client/delivery/bus-wait.ts";

describe("slicedForward", () => {
	test("a long wait goes to the server in slices of at most 20 s until the deadline", async () => {
		const asked: (number | undefined)[] = [];
		let now = 0;
		const forward = async (args: WaitArgs) => {
			asked.push(args.timeoutSeconds);
			now += (args.timeoutSeconds ?? 30) * 1000;
			return [];
		};
		expect(await slicedForward(forward, () => now)({ timeoutSeconds: 50, from: "lead" }, 60_000)).toEqual([]);
		expect(asked).toEqual([20, 20, 10]);
	});

	test("it returns as soon as a slice brings entries", async () => {
		const asked: (number | undefined)[] = [];
		const forward = async (args: WaitArgs) => {
			asked.push(args.timeoutSeconds);
			return asked.length === 2 ? [{ id: 1 }] : [];
		};
		expect(await slicedForward(forward, () => 0)({ timeoutSeconds: 300 }, 310_000)).toEqual([{ id: 1 }]);
		expect(asked).toEqual([20, 20]);
	});

	test("an answer that is no entry list ends it, and a short wait is one call", async () => {
		const asked: (number | undefined)[] = [];
		const forward = async (args: WaitArgs) => {
			asked.push(args.timeoutSeconds);
			return { ok: true };
		};
		expect(await slicedForward(forward, () => 0)({ timeoutSeconds: 5 }, 15_000)).toEqual({ ok: true });
		expect(asked).toEqual([5]);
	});
});
