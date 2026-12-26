/** Package fitness of the pi package (`specs/pi-adapter/analysis.md` §2.4, §7.2): a pi package and nothing else, complete in its folder. */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const PACKAGE = join(ROOT, "extension", "pi");

interface Manifest {
	version: string;
	keywords?: string[];
	files?: string[];
	pi?: { extensions?: string[] };
	omp?: unknown;
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

const read = (path: string): Manifest => JSON.parse(readFileSync(path, "utf8")) as Manifest;
const pi = read(join(PACKAGE, "package.json"));
const root = read(join(ROOT, "package.json"));

describe("the pi package manifest", () => {
	test("it is a pi package only: pi manifest, pi-package keyword, no omp manifest", () => {
		expect(pi.pi).toEqual({ extensions: ["./dist/index.js"] });
		expect(pi.keywords).toContain("pi-package");
		expect(pi.omp).toBeUndefined();
		expect(pi.keywords).not.toContain("omp-plugin");
	});

	test("pi supplies its SDK and typebox: \"*\" peers, no runtime dependency", () => {
		expect(pi.peerDependencies).toEqual({ "@earendil-works/pi-coding-agent": "*", typebox: "*" });
		expect(pi.dependencies).toBeUndefined();
	});

	test("it ships the bundle, and an install from git runs no script", () => {
		expect(pi.files?.toSorted()).toEqual(["CHANGELOG.md", "LICENSE", "README.md", "dist"]);
		expect(pi.files?.filter(file => !existsSync(join(PACKAGE, file)))).toEqual([]);
		expect(pi.scripts).toBeUndefined();
	});

	test("the changelog and the install commands of the README name its version", () => {
		expect(readFileSync(join(PACKAGE, "CHANGELOG.md"), "utf8")).toContain(`## [${pi.version}]`);
		const tags = readFileSync(join(PACKAGE, "README.md"), "utf8").match(/pi-v\d+\.\d+\.\d+/g) ?? [];
		expect(new Set(tags)).toEqual(new Set([`pi-v${pi.version}`]));
	});

	test("the repository root stays the omp package, without a pi manifest", () => {
		expect(root.pi).toBeUndefined();
		expect(root.omp).toBeDefined();
	});
});
