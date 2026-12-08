import { describe, expect, test } from "bun:test";
import { spawnRunner } from "../../../../extension/pi/lib/process/runner.ts";

/** A child process that would outlive every test. Real time on purpose: execFile's own timeout kills it, which fake timers cannot drive. */
const sleeper: [string, string[]] = [process.execPath, ["-e", "setTimeout(() => {}, 30000)"]];

describe("spawnRunner", () => {
	test("resolves with the exit code and output", async () => {
		expect(await spawnRunner(process.execPath, ["-e", "console.log('out'); process.exit(3)"])).toEqual({ code: 3, stdout: "out\n", stderr: "" });
	});

	test("pipes input to the command's stdin and closes it", async () => {
		const echo = "process.stdin.setEncoding('utf8'); let s = ''; process.stdin.on('data', d => (s += d)).on('end', () => process.stdout.write(s.toUpperCase()))";
		expect(await spawnRunner(process.execPath, ["-e", echo], { input: "hällo\nwelt" })).toEqual({ code: 0, stdout: "HÄLLO\nWELT", stderr: "" });
	});

	test("kills a command that outlives its timeout and rejects", async () => {
		await expect(spawnRunner(...sleeper, { timeoutMs: 200 })).rejects.toThrow(`run ${process.execPath}: timed out after 200 ms`);
	});

	test("kills a command when its signal aborts and rejects", async () => {
		const controller = new AbortController();
		const run = spawnRunner(...sleeper, { signal: controller.signal });
		controller.abort();
		await expect(run).rejects.toThrow(`run ${process.execPath}: aborted`);
	});
});
