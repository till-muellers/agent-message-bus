/**
 * Bundles the packages a harness installs from a folder of this repository without the rest of it: each becomes one
 * self-contained module, committed in the folder. `bun run bundle` writes them; with `--check` it writes nothing and
 * fails when a committed file differs from a fresh build (`tests/bundle.test.ts`).
 */
import { join, resolve } from "node:path";

interface Bundle {
	entry: string;
	output: string;
	/** What the harness supplies at run time and the bundle therefore imports. */
	external: string[];
}

const BUNDLES: Bundle[] = [{ entry: "extension/pi/index.ts", output: "extension/pi/dist/index.js", external: ["@earendil-works/*", "typebox", "typebox/*"] }];

async function bundle({ entry, external }: Bundle): Promise<string> {
	const result = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", external, metafile: true });
	const [module] = result.outputs;
	if (!module || result.outputs.length > 1) throw new Error(`${entry} needs files beside its bundle`);
	const imported = Object.values(result.metafile?.outputs ?? {}).flatMap(output => output.imports.map(({ path }) => path));
	const foreign = imported.filter(path => !path.startsWith("node:") && !external.some(name => (name.endsWith("*") ? path.startsWith(name.slice(0, -1)) : path === name)));
	if (foreign.length > 0) throw new Error(`${entry} imports what its harness does not supply: ${foreign.join(", ")}`);
	return module.text();
}

/** The committed files, by path from the repository root, as a fresh build makes them. */
async function build(): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	for (const it of BUNDLES) files[it.output] = await bundle(it);
	return files;
}

const root = resolve(import.meta.dir, "..");
// Bun writes the source paths into the bundle relative to the working directory.
process.chdir(root);
const files = await build();
if (process.argv.includes("--check")) {
	const committed = await Promise.all(Object.keys(files).map(async path => [path, await Bun.file(join(root, path)).text().catch(() => "")] as const));
	const stale = committed.filter(([path, text]) => text !== files[path]).map(([path]) => path);
	if (stale.length > 0) {
		console.error(`out of date, run "bun run bundle": ${stale.join(", ")}`);
		process.exitCode = 1;
	}
} else {
	for (const [path, text] of Object.entries(files)) await Bun.write(join(root, path), text);
}
