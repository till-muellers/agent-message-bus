/**
 * Layout fitness: the module folders of the packages under `extension/` and the import graph between them
 * (`docs/design/arch/client.md` §1, `docs/design/specs/pi-adapter/analysis.md` §7.2).
 *
 * The host-neutral client library is `extension/client/<folder>/`; everything that puts an agent on the bus uses it. The
 * omp package keeps its own modules under `extension/lib/<folder>/`; the pi package (`extension/pi/`) and the opencode
 * package (`extension/opencode/`) are adapters (`index.ts`, `adapter/`). A folder name means the same layer in the library and in the omp package, so the omp
 * package's `connection/` may import the library's `bus/` as it imported its own; only `session/` differs, which in the
 * library is one agent's bus session behind a harness (`client/session`). The graph rules hold across both: the import
 * graph stays acyclic, `bus/` and `process/` stay leaves, `render/` does not reach into `delivery/`, only
 * `render/entry-label.ts` interprets the entry types (§4.2), only the wiring roots see the whole graph, and the allowed
 * edges between folders are exactly the ones `client.md` §1.3 lists. The package boundary: the library imports nothing
 * outside itself and no harness SDK, and only its `session/` imports `typebox`; the omp package is installed without
 * `typebox`, so it imports no `client/session`, nor `client/index.ts`, which exports it; an adapter package imports nothing
 * but itself and the library. The MCP server (`extension/mcp/`) is flat modules wired by its `index.ts`, importing only
 * itself, the library and Node's builtins, and imported by nobody.
 * Test files mirror those folders, and only `fakes.ts` (`useTempDirs`, which removes them) makes temp dirs.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const EXTENSION = join(ROOT, "extension");
const CLIENT = join(EXTENSION, "client");
const TESTS = join(ROOT, "tests");

/** The feature folders of the omp package's `lib/` (`client.md` §1.1). */
const FOLDERS: Record<string, true> = {
	bus: true,
	session: true,
	connection: true,
	tools: true,
	delivery: true,
	render: true,
	context: true,
	commands: true,
	"local-server": true,
	spawn: true,
	launch: true,
	process: true,
	version: true,
	shared: true,
};

/** The library's folder that puts the others together to one agent's bus session behind a harness. */
const CLIENT_SESSION = "client/session";

/** The folders of the host-neutral client library (analysis.md §7.2). */
const CLIENT_FOLDERS: Record<string, true> = {
	[CLIENT_SESSION]: true,
	bus: true,
	connection: true,
	delivery: true,
	context: true,
	render: true,
	process: true,
	version: true,
};

/** The import edges between two feature folders that `client.md` §1.3 allows. */
const GRAPH_EDGES: Record<string, true> = {
	"commands>session": true,
	"commands>bus": true,
	"commands>shared": true,
	"commands>connection": true,
	"commands>local-server": true,
	"commands>spawn": true,
	"commands>version": true,
	"connection>session": true,
	"connection>tools": true,
	"connection>delivery": true,
	"connection>version": true,
	"connection>bus": true,
	"connection>render": true,
	"context>delivery": true,
	"context>render": true,
	"context>bus": true,
	"tools>delivery": true,
	"tools>render": true,
	"tools>bus": true,
	"delivery>render": true,
	"delivery>bus": true,
	"render>bus": true,
	"session>bus": true,
	"session>shared": true,
	"spawn>launch": true,
	"spawn>version": true,
	"spawn>bus": true,
	"spawn>process": true,
	"spawn>render": true,
	"launch>process": true,
	"local-server>process": true,
	"local-server>bus": true,
	"local-server>session": true,
	"local-server>shared": true,
	"spawn>tools": true,
	"version>process": true,
	"bus>shared": true,
	[`${CLIENT_SESSION}>bus`]: true,
	[`${CLIENT_SESSION}>connection`]: true,
	[`${CLIENT_SESSION}>context`]: true,
	[`${CLIENT_SESSION}>delivery`]: true,
	[`${CLIENT_SESSION}>render`]: true,
};

/** The test files that live in `tests/` itself: the shared doubles and the suites of the wiring root and the repo. */
const ROOT_TESTS: Record<string, true> = {
	"bundle.test.ts": true,
	"fakes.ts": true,
	"index.test.ts": true,
	"layout.test.ts": true,
	"package.test.ts": true,
	"server-tools.ts": true,
	"workflows.test.ts": true,
};

/** The test files that live in `tests/pi/` itself: the pi doubles and the suites of the pi package as a whole. */
const PI_ROOT_TESTS: Record<string, true> = {
	"bus-wait.test.ts": true,
	"fake-pi.ts": true,
	"index.test.ts": true,
	"package.test.ts": true,
	"parity.test.ts": true,
	"parity.ts": true,
	"settings.test.ts": true,
};

/** The test files that live in `tests/opencode/` itself: the opencode double and the suite of the opencode package. */
const OPENCODE_ROOT_TESTS: Record<string, true> = {
	"fake-opencode.ts": true,
	"index.test.ts": true,
	"package.test.ts": true,
};

/** The modules allowed to see the whole graph: the wiring roots of the packages and the omp session. */
const ROOTS: Record<string, true> = {
	"index.ts": true,
	"lib/session/session.ts": true,
	"client/index.ts": true,
	"pi/index.ts": true,
	"opencode/index.ts": true,
	"mcp/index.ts": true,
};

/** The folder of an adapter package's modules: they wire the host-neutral modules into its harness. */
const ADAPTER = "adapter";

/** The adapter packages and the test files that live in the root of their test folder. */
const ADAPTERS = { pi: PI_ROOT_TESTS, opencode: OPENCODE_ROOT_TESTS };
type AdapterPackage = keyof typeof ADAPTERS;
const isAdapter = (name: string): name is AdapterPackage => Object.hasOwn(ADAPTERS, name);

/** The folder of the MCP server's modules: flat files that wire the host-neutral modules into an MCP stdio server. */
const MCP = "mcp";

const TYPEBOX = /^typebox(?:\/|$)/;

/** A module of the extension. */
interface Module {
	/** Path relative to `extension/`, with `/` separators. */
	rel: string;
	/** The package the module belongs to. */
	pkg: "omp" | "client" | "mcp" | AdapterPackage;
	/** The feature folder the module lives in; `""` while it sits flat in its package, `index` for a wiring root. */
	folder: string;
	/** The file's absolute path. */
	path: string;
}

/** An import edge between two modules of the extension. */
interface Edge {
	from: string;
	to: string;
}

/** Every `.ts` file below `dir`, absolute; installed packages are not the repo's. */
function tsFiles(dir: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules") continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...tsFiles(path));
		else if (entry.name.endsWith(".ts")) found.push(path);
	}
	return found;
}

/** The folder of a module from its path parts below its package root. */
function folderOf(parts: readonly string[]): string {
	if (parts[0] === "lib") return parts.length > 2 ? parts[1] : "";
	return parts[0] === ADAPTER ? ADAPTER : "index";
}

/** The folder of a library module: `client/<folder>/`, the public surface `index`; `""` for any other flat file. */
function clientFolderOf(parts: readonly string[]): string {
	if (parts.length === 2) return parts[1] === "index.ts" ? "index" : "";
	return parts[1] === "session" ? CLIENT_SESSION : parts[1];
}

/** The folder of an MCP server module: flat in `extension/mcp/`, the wiring root `index`; `""` when nested. */
function mcpFolderOf(parts: readonly string[]): string {
	if (parts.length !== 2) return "";
	return parts[1] === "index.ts" ? "index" : MCP;
}

/** The modules of the packages. */
function modules(): Module[] {
	return tsFiles(EXTENSION).map(path => {
		const parts = relative(EXTENSION, path).split(sep);
		const base = { rel: parts.join("/"), path };
		if (parts[0] === MCP) return { ...base, pkg: MCP, folder: mcpFolderOf(parts) };
		if (parts[0] === "client") return { ...base, pkg: "client", folder: clientFolderOf(parts) };
		if (isAdapter(parts[0])) return { ...base, pkg: parts[0], folder: folderOf(parts.slice(1)) };
		return { ...base, pkg: "omp", folder: folderOf(parts) };
	});
}

/** The import specifiers of a module: relative ones, or bare ones with `bare`. */
function importsOf(path: string, bare = false): string[] {
	const source = readFileSync(path, "utf8");
	const specs: string[] = [];
	for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
		if (match[1].startsWith(".") !== bare) specs.push(match[1]);
	}
	return specs;
}

/** The import edges between the extension's modules. */
function moduleEdges(): Edge[] {
	const edges: Edge[] = [];
	for (const file of tsFiles(EXTENSION)) {
		for (const spec of importsOf(file)) edges.push({ from: file, to: resolve(dirname(file), spec) });
	}
	return edges;
}

const MODULES = modules();
const BY_PATH = new Map(MODULES.map(module => [module.path, module]));
const EDGES = moduleEdges();

/** The edges as `from -> to`, relative to `extension/`. */
const show = (edges: readonly Edge[]): string[] => edges.map(edge => `${relative(EXTENSION, edge.from)} -> ${relative(EXTENSION, edge.to)}`);

/** The folders that hold at least one module; without `client/session`, which the omp package never reaches. */
function usedFolders(): string[] {
	return [...new Set(MODULES.map(module => module.folder))].filter(folder => !["", "index", ADAPTER, MCP, CLIENT_SESSION].includes(folder));
}

/** The folders a module reaches, directly or through another module. */
function reachableFolders(module: Module): Set<string> {
	const reached = new Set<string>();
	const seen = new Set<string>();
	const walk = (path: string): void => {
		for (const edge of EDGES) {
			if (edge.from !== path) continue;
			const target = BY_PATH.get(edge.to);
			if (!target || seen.has(target.path)) continue;
			seen.add(target.path);
			reached.add(target.folder);
			walk(target.path);
		}
	};
	walk(module.path);
	return reached;
}

describe("extension layout", () => {
	test("every module file lives in a feature folder", () => {
		const loose = MODULES.filter(module => {
			if (module.folder === "index" || module.folder === ADAPTER || module.folder === MCP) return false;
			if (module.pkg === "omp") return !FOLDERS[module.folder];
			return module.pkg !== "client" || !CLIENT_FOLDERS[module.folder];
		}).map(module => module.rel);
		expect(loose).toEqual([]);
	});

	test("a package root holds only its wiring root, index.ts", () => {
		const loose = MODULES.filter(module => module.folder === "index" && !ROOTS[module.rel]).map(module => module.rel);
		expect(loose).toEqual([]);
	});

	test("the import graph has no cycle", () => {
		const byFile = new Map<string, string[]>();
		for (const file of tsFiles(EXTENSION)) byFile.set(file, []);
		for (const edge of EDGES) byFile.get(edge.from)?.push(edge.to);
		const state = new Map<string, "open" | "closed">();
		const inCycle = new Set<string>();
		const visit = (file: string, path: string[]): void => {
			state.set(file, "open");
			for (const next of byFile.get(file) ?? []) {
				if (!byFile.has(next)) continue;
				if (state.get(next) === "open") {
					for (const member of path.slice(path.indexOf(next))) inCycle.add(member);
					inCycle.add(next);
				} else if (!state.has(next)) visit(next, [...path, next]);
			}
			state.set(file, "closed");
		};
		for (const file of byFile.keys()) if (!state.has(file)) visit(file, [file]);
		expect([...inCycle].map(file => relative(EXTENSION, file).split(sep).join("/"))).toEqual([]);
	});

	test("bus and process are leaves: they import only themselves and shared", () => {
		const offenders = EDGES.filter(edge => {
			const from = BY_PATH.get(edge.from);
			const to = BY_PATH.get(edge.to);
			if (!from || !to) return false;
			if (from.folder !== "bus" && from.folder !== "process") return false;
			return to.folder !== from.folder && to.folder !== "shared";
		});
		expect(show(offenders)).toEqual([]);
	});

	test("render never imports delivery", () => {
		const offenders = EDGES.filter(edge => BY_PATH.get(edge.from)?.folder === "render" && BY_PATH.get(edge.to)?.folder === "delivery");
		expect(show(offenders)).toEqual([]);
	});

	test("only bus/entry.ts and render/entry-label.ts name the entry types", () => {
		const types = /\b(direct_message|topic_message|topic_closed|thread_post|thread_removed|blackboard_removed)\b/;
		const offenders = MODULES.filter(module => module.rel !== "client/bus/entry.ts" && module.rel !== "client/render/entry-label.ts")
			.filter(module => types.test(readFileSync(module.path, "utf8")))
			.map(module => module.rel);
		expect(offenders).toEqual([]);
	});

	test("no import edge leaves the allowed set", () => {
		const offenders = EDGES.filter(edge => {
			const from = BY_PATH.get(edge.from);
			const to = BY_PATH.get(edge.to);
			if (!from || !to || from.folder === to.folder) return false;
			// The wiring roots and the adapters wire the folders together; the allowed set describes the edges between the folders.
			if (ROOTS[from.rel] || from.folder === ADAPTER || from.folder === MCP) return false;
			return !GRAPH_EDGES[`${from.folder}>${to.folder}`];
		}).map(edge => {
			const from = BY_PATH.get(edge.from);
			const to = BY_PATH.get(edge.to);
			return `${from?.folder} -> ${to?.folder} (${relative(EXTENSION, edge.from)})`;
		});
		expect(offenders).toEqual([]);
	});

	test("only the wiring roots and the session see the whole graph", () => {
		const folders = usedFolders();
		const offenders = MODULES.filter(module => !ROOTS[module.rel])
			.filter(module => {
				const reached = reachableFolders(module);
				return folders.every(folder => reached.has(folder));
			})
			.map(module => module.rel);
		expect(offenders).toEqual([]);
	});
});

describe("package boundary", () => {
	test.each(Object.keys(ADAPTERS))("the %s package imports only itself and the library", name => {
		const offenders = EDGES.filter(edge => BY_PATH.get(edge.from)?.pkg === name && !edge.to.startsWith(join(EXTENSION, name) + sep) && !edge.to.startsWith(CLIENT + sep));
		expect(show(offenders)).toEqual([]);
	});

	test("the library imports nothing outside itself", () => {
		const offenders = EDGES.filter(edge => BY_PATH.get(edge.from)?.pkg === "client" && BY_PATH.get(edge.to)?.pkg !== "client");
		expect(show(offenders)).toEqual([]);
	});

	test("the library imports no package but typebox, and that only in session/", () => {
		const offenders = MODULES.filter(module => module.pkg === "client").flatMap(module =>
			importsOf(module.path, true)
				.filter(spec => !spec.startsWith("node:") && !(TYPEBOX.test(spec) && module.folder === CLIENT_SESSION))
				.map(spec => `${module.rel}: ${spec}`),
		);
		expect(offenders).toEqual([]);
	});

	test("the adapter packages import no omp SDK", () => {
		const offenders = MODULES.filter(module => isAdapter(module.pkg)).flatMap(module =>
			importsOf(module.path, true)
				.filter(spec => spec.startsWith("@oh-my-pi/"))
				.map(spec => `${module.rel}: ${spec}`),
		);
		expect(offenders).toEqual([]);
	});

	test("the omp package imports nothing of the adapter packages and nothing of the library that needs typebox", () => {
		const offenders = EDGES.filter(edge => {
			const to = BY_PATH.get(edge.to);
			if (BY_PATH.get(edge.from)?.pkg !== "omp" || to === undefined) return false;
			return isAdapter(to.pkg) || to.folder === CLIENT_SESSION || to.rel === "client/index.ts";
		});
		expect(show(offenders)).toEqual([]);
	});

	test("the mcp package imports only itself and the library", () => {
		const offenders = EDGES.filter(edge => {
			if (BY_PATH.get(edge.from)?.pkg !== MCP || edge.to.endsWith(".json")) return false;
			const to = BY_PATH.get(edge.to);
			return to === undefined || (to.pkg !== MCP && to.pkg !== "client");
		});
		expect(show(offenders)).toEqual([]);
	});

	test("the mcp package imports no package, only Node's builtins", () => {
		const offenders = MODULES.filter(module => module.pkg === MCP).flatMap(module =>
			importsOf(module.path, true)
				.filter(spec => !spec.startsWith("node:"))
				.map(spec => `${module.rel}: ${spec}`),
		);
		expect(offenders).toEqual([]);
	});

	test("no other package imports the mcp package", () => {
		const offenders = EDGES.filter(edge => BY_PATH.get(edge.from)?.pkg !== MCP && BY_PATH.get(edge.to)?.pkg === MCP);
		expect(show(offenders)).toEqual([]);
	});
});

/** Whether a test file under `tests/<prefix>` imports a module of the folder `extensionDir`. */
function testsFolder(rel: string, extensionDir: string): boolean {
	const path = join(TESTS, rel);
	return importsOf(path).some(specifier => {
		const target = resolve(dirname(path), specifier);
		return target.startsWith(extensionDir + sep) && target.endsWith(".ts");
	});
}

/** Whether a test file of an adapter package sits where the module it tests sits. */
function adapterTestPlaced(rel: string, name: AdapterPackage): boolean {
	const parts = rel.split("/").slice(1);
	if (parts.length === 1) return ADAPTERS[name][parts[0]] === true;
	if (parts[0] === ADAPTER && parts.length === 2) return testsFolder(rel, join(EXTENSION, name, ADAPTER));
	return false;
}

describe("test layout", () => {
	test("every test file in a folder tests the modules of that folder", () => {
		const offenders = tsFiles(TESTS)
			.map(file => relative(TESTS, file).split(sep).join("/"))
			.filter(rel => {
				if (!rel.includes("/")) return !ROOT_TESTS[rel];
				const [folder] = rel.split("/");
				if (isAdapter(folder)) return !adapterTestPlaced(rel, folder);
				if (folder === "client") return rel.split("/").length !== 3 || !testsFolder(rel, join(CLIENT, rel.split("/")[1]));
				if (folder === MCP) return rel.split("/").length !== 2 || !testsFolder(rel, join(EXTENSION, MCP));
				if (!FOLDERS[folder]) return true;
				return !testsFolder(rel, join(EXTENSION, "lib", folder));
			});
		expect(offenders).toEqual([]);
	});

	test("test files make temp dirs only through useTempDirs, which removes them after each test", () => {
		const offenders = tsFiles(TESTS)
			.filter(file => relative(TESTS, file) !== "fakes.ts" && /\bmkdtemp(Sync)?\s*\(|\btmpdir\s*\(/.test(readFileSync(file, "utf8")))
			.map(file => relative(TESTS, file).split(sep).join("/"));
		expect(offenders).toEqual([]);
	});
});
