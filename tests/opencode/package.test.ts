/** Package fitness of the opencode plugin: its documents name the version it is released as. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const PACKAGE = resolve(import.meta.dir, "..", "..", "extension", "opencode");
const { version } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as { version: string };

test("the changelog and the install commands of the README name its version", () => {
	expect(readFileSync(join(PACKAGE, "CHANGELOG.md"), "utf8")).toContain(`## [${version}]`);
	const tags = readFileSync(join(PACKAGE, "README.md"), "utf8").match(/opencode-v\d+\.\d+\.\d+/g) ?? [];
	expect(new Set(tags)).toEqual(new Set([`opencode-v${version}`]));
});
