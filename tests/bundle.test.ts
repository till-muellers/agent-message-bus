/** The committed bundles are what the sources build: a harness installs them, never the sources. */
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

test("every committed bundle is fresh", async () => {
	const check = Bun.spawn([process.execPath, join(ROOT, "scripts", "bundle.ts"), "--check"], { cwd: ROOT, stderr: "pipe" });
	expect(await new Response(check.stderr).text()).toBe("");
	expect(await check.exited).toBe(0);
}, 30_000);
