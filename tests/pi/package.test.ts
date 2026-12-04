/** Package fitness of the pi package (`specs/pi-adapter/analysis.md` §2.4, §7.2): a pi package and nothing else. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");

interface Manifest {
	name: string;
	version: string;
	keywords?: string[];
	files?: string[];
	pi?: { extensions?: string[] };
	omp?: unknown;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

const read = (path: string): Manifest => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as Manifest;
const pi = read("extension/pi/package.json");
const root = read("package.json");

describe("the pi package manifest", () => {
	test("it is a pi package only: pi manifest, pi-package keyword, no omp manifest", () => {
		expect(pi.pi).toEqual({ extensions: ["./index.ts"] });
		expect(pi.keywords).toContain("pi-package");
		expect(pi.omp).toBeUndefined();
		expect(pi.keywords).not.toContain("omp-plugin");
	});

	test("pi supplies its SDK and typebox: \"*\" peers, no runtime dependency", () => {
		expect(pi.peerDependencies).toEqual({ "@earendil-works/pi-coding-agent": "*", typebox: "*" });
		expect(pi.dependencies).toBeUndefined();
	});

	test("it ships what the extension loads", () => {
		expect(pi.files?.toSorted()).toEqual(["CHANGELOG.md", "LICENSE", "README.md", "adapter", "index.ts", "lib"]);
	});

	test("its version moves with the repository's, the single source of a release tag", () => {
		expect(pi.version).toBe(root.version);
	});

	test("the repository root stays the omp package, without a pi manifest", () => {
		expect(root.pi).toBeUndefined();
		expect(root.omp).toBeDefined();
	});
});
