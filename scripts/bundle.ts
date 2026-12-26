/**
 * Bundles the packages a harness installs from a folder of this repository without the rest of it: each becomes one
 * self-contained module, committed in the folder. `bun run bundle` writes them; with `--check` it writes nothing and
 * fails when a committed file differs from a fresh build (`tests/bundle.test.ts`).
 *
 * opencode installs a folder with npm, which would fetch the dependencies a `package.json` lists and run its scripts,
 * so its bundle gets a `package.json` of its own with neither.
 */
import { basename, dirname, join, resolve } from "node:path";

interface Bundle {
	entry: string;
	output: string;
	/** What the harness supplies at run time and the bundle therefore imports. */
	external: string[];
	/** The package's own `package.json`, when the folder of the output is installed alone and needs one. */
	manifest?: string;
}

const BUNDLES: Bundle[] = [
	{ entry: "extension/pi/index.ts", output: "extension/pi/dist/index.js", external: ["@earendil-works/*", "typebox", "typebox/*"] },
	{ entry: "extension/opencode/index.ts", output: "extension/opencode/dist/index.js", external: [], manifest: "extension/opencode/package.json" },
];

async function bundle({ entry, external }: Bundle): Promise<string> {
	const result = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", external, metafile: true });
	const [module] = result.outputs;
	if (!module || result.outputs.length > 1) throw new Error(`${entry} needs files beside its bundle`);
	const imported = Object.values(result.metafile?.outputs ?? {}).flatMap(output => output.imports.map(({ path }) => path));
	const foreign = imported.filter(path => !path.startsWith("node:") && !external.some(name => (name.endsWith("*") ? path.startsWith(name.slice(0, -1)) : path === name)));
	if (foreign.length > 0) throw new Error(`${entry} imports what its harness does not supply: ${foreign.join(", ")}`);
	return module.text();
}

/** The `package.json` beside a bundle that is installed alone. */
async function installedManifest(path: string, output: string): Promise<string> {
	const { name, version, description } = (await Bun.file(path).json()) as Record<string, string>;
	return `${JSON.stringify({ name, version, description, private: true, type: "module", exports: `./${basename(output)}` }, null, "\t")}\n`;
}

/** The committed files, by path from the repository root, as a fresh build makes them. */
async function build(): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	for (const it of BUNDLES) {
		files[it.output] = await bundle(it);
		if (it.manifest) files[`${dirname(it.output)}/package.json`] = await installedManifest(it.manifest, it.output);
	}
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
