# Project guide — agent-message-bus

Conventions and working method for contributors and coding agents in this repo.

## Stack
- Server: Go (`server/`), SQLite embedded via pure-Go `modernc.org/sqlite`, MCP via `github.com/modelcontextprotocol/go-sdk`. One static binary, `CGO_ENABLED=0`.
- omp plugin: TypeScript on Bun (`extension/`), typechecked with `tsc --noEmit`.
- Web GUI: strict TypeScript on Bun without a framework (`gui/`, its own `package.json` and `tsconfig.json`), bundled into `server/internal/web/dist/` and embedded by the server.
- Python: release tooling only (`scripts/build.py`, `scripts/release_version.py`).
- CI: GitHub Actions ([`.github/workflows/`](../.github/workflows/)); see [Git workflow and CI](#git-workflow-and-ci-git-flow).

## Layout

|Path|Contents|
|---|---|
|`server/`|Go server. `main.go`, `cmd/tooldoc/`, `internal/`, `migrations/`, `spec/`.|
|`extension/`|omp extension (TypeScript). `index.ts` wires `lib/<feature>/`; `lib/shared/` holds generic helpers no feature owns (command argument parsing and the `CommandResult` shape, the owner-only credential file store).|
|`extension/client/`|Host-neutral client library: bus client, connection start, delivery, context block, envelopes, and in `session/` one agent's bus session behind `BusHost`, the interface a harness implements. Imports no harness SDK; only `session/` (and `index.ts`, which exports it) needs `typebox`. The omp extension, the pi package, the opencode plugin and the MCP server import it by relative path.|
|`extension/pi/`|pi package (`package.json` with a pi manifest only, a bun workspace of the root). `index.ts` wires `adapter/` (`BusHost` for pi, delivery modes, settings command, process state). Installed without the rest of the repository, so the manifest points at the committed bundle `dist/index.js`; `bun run bundle` (`scripts/bundle.ts`) writes it, `tests/bundle.test.ts` fails while it is stale.|
|`extension/opencode/`|opencode plugin (a bun workspace of the root for its type and test dependencies). `index.ts` wires `adapter/` (`BusHost` for opencode, own session, reports, process state, plugin RPC). Installed as `dist/` alone, bundle and generated `package.json`, both written by `bun run bundle`.|
|`extension/mcp/`|stdio MCP server for one agent in one space (tools, optional delivery command). Flat files, one feature each, wired by `index.ts` (the process) and `server.ts` (one config); imports only itself, `extension/client/` and Node builtins. `bun run build:mcp` bundles it into `dist/mcp/agent-message-bus-mcp.js` (git-ignored) for Node.|
|`tests/`|Per-module `*.test.ts` (bun) mirroring the `extension/lib/<feature>/` folders, with the shared `fakes.ts`, the server's tools read from its ledger (`server-tools.ts`) and the launcher tests in `launch/`; `tests/client/` mirrors `extension/client/`; `tests/pi/` mirrors `extension/pi/` (`adapter/`, the fake pi in `fake-pi.ts`, what the package registers compared with a released one in `parity.test.ts`); `tests/opencode/` mirrors `extension/opencode/` (the fake opencode in `fake-opencode.ts`); `tests/mcp/` mirrors `extension/mcp/` (`index.test.ts` builds the bundle and runs it under node); plus `test_*.py` (pytest) for `scripts/`.|
|`gui/`|Web GUI: `src/` (browser code), `tests/` (bun), `scripts/build.ts` (bundles into `server/internal/web/dist/`), `index.html` (shell template).|
|`scripts/build.py`|Release build: builds the GUI (`--skip-gui` to skip), cross-compiles the server and writes `SHA256SUMS`.|
|`scripts/release_version.py`|First step of `release.yml`: the tag is a SemVer version `v<MAJOR.MINOR.PATCH[-PRERELEASE]>` equal to the `package.json` version.|
|`docs/design/`|Committed design: `specs/` is the frozen input (the scenarios move to `server/spec/` when their slice is implemented); `arch/` holds the architecture, of which `contracts.md` and `BACKLOG.md` stay living and change only in the feature that changes a contract or the backlog.|
|`.omp/`|This guide and the hard rules (`RULES.md`).|

## Commands
- Go test: `cd server && go test ./...` (single pkg: `go test ./internal/<feature>/...`, single test: `go test -run TestName ./path`)
- Go race + cover: `go test -race -cover ./...` (needs CGO)
- Go lint/format: `gofmt -l .`, `go vet ./...`, `golangci-lint run ./...`
- TS: `bun test tests/`, `bun run typecheck`; committed bundles after a change to a bundled package or to `extension/client/`: `bun run bundle`; MCP server bundle: `bun run build:mcp`
- GUI: `cd gui && bun test && bun run typecheck`; build into the embed dir with `bun run build:gui` (repo root). Go builds and tests work without it (fallback page at `/web/`).
- Python: `pytest tests`, `ruff format --check .`, `ruff check .` (settings in `ruff.toml`, which requires ruff 0.17.3 like CI, e.g. `uvx ruff@0.17.3 check .`; `ruff format .` to fix)
- Tool ledger: `cd server && go run ./cmd/tooldoc > TOOLS.md`

## Architecture
- `server/main.go`: wiring and CLI dispatch only, no logic: config, CLI dispatch, DB, migrations, `server.Serve`.
- `server/internal/<feature>/`: one folder per feature (`auth`, `inbox`, `spaces`, `invites`, `messaging`, `blackboards`, `overview`). `internal/guide` is not a feature: it holds only the embedded guide text (below).
  - `service.go`: business logic
  - `repository.go`: all SQL of the feature, as package functions over `db.DBTX` (no repository interfaces)
  - `*_test.go`: table-driven tests next to the code, real SQLite via `internal/platform/db/dbtest`
- **Features own their tables.** Each feature writes only its own tables. Cross-feature effects go through hooks (`spaces.CreationHook`, `spaces.DepartureHook`, `spaces.RevocationHook`, passed together in the `spaces.Hooks` parameter object; `spaces.ReadmissionHook`, passed to `spaces.NewAdmitter`) and service methods, inside the caller's transaction: the feature that runs the operation opens it (`db.InTx`, or `inbox.InTx` when it produces inbox entries) and passes it on as `db.DBTX`. `internal/overview` is a read composition (the space overview and the web GUI state): it owns no table, resolves the caller once and reads only through the spaces, messaging, blackboards, invites and inbox services; only `internal/tools`, `internal/web` and the `internal/server` wiring import it. Rights rules live in `spaces.Membership` (`Leads`, `Joined`, `MaySeeInvites`); transports ask them, never re-implement them.
- Transports are thin: `internal/tools` (the handler layer: one registry of `bus_*` tools), `internal/rpc`, `internal/mcpserver`, `internal/admin`, `internal/web` (the web GUI backend: embedded app, cookie sessions re-validated per request; served only on its own listener `AMB_WEB_ADDR`, never on the API listener); `internal/server` composes everything (`Build` returns the API and GUI handlers, `Routes`/`WebRoutes`, `Run` serves both listeners, `Serve` builds, opens the listeners, publishes the instance and runs).
- `internal/guide`: the agent guide (`guide.md`, embedded, ≤ 4000 characters, the same for every token). It is served as the MCP `instructions`, as `GET /v1/guide` and as the TOOLS.md section "Working on the bus"; edit `guide.md`, then regenerate TOOLS.md.
- `internal/domain/`: business rules shared by features (names, body and title limits).
- `internal/platform/`: infrastructure that is not business logic (apperr, db, broker, httpx, httpserver, config, instance, detach). Some packages have a single consumer (`broker`, `httpserver`, `detach`): they live here because they are infrastructure, not because they are shared.
- `server/migrations/`: numbered SQL files; schema never inline in Go code.
- Dependencies point inward: transport → service → repository/platform. Never the reverse.
- Behaviour is specified in `server/spec/*.feature`; keep it in sync.

## Workflow
### Understand the specs
- Ask if requirements are unclear.
- Map the specs on the codebase. Try to answer these questions:
	- WHAT do I have to change or extend? Is this a new feature?
	- Is there an EXTENSION SEAM meant for my task (e.g. `spaces.CreationHook`/`DepartureHook`/`RevocationHook` via `spaces.Hooks`, `spaces.ReadmissionHook`, the tool registry, `inbox.InTx` with `inbox.Sender`)?
		- What pattern does it follow (strategy, hook, decorator, ...)?
		- Was it really made for tasks like mine? Is there an alternative?
		- Does it provide the required abstractions, or does it have to be expanded?
	- Is there code similar to my use case? What can I learn from it?
- Ask before introducing, touching or extending shared code (`internal/platform/`, `internal/domain/`, `extension/lib/shared/`). Name what you want to add and why, and what has to be de-hardcoded.
- Expect gentle pushback. Justify your claims well.

### Turn specs into plan
- Plan first: restate the task, list the files you'll touch, write a todo list.
- One feature or behaviour per change: small, reviewable diffs on a `feature/<name>` branch ([Git workflow and CI](#git-workflow-and-ci-git-flow)).
- Every functionality gets its own file. Don't grow existing files into catch-alls.
- Add logical steps. Aim for small commits.

### Start to code!
- REFACTOR until the change fits into the existing code easily.
- TDD, strictly:
	- RED: write a failing test (and the Gherkin scenario in `server/spec/` for behaviour changes), run it, confirm it fails for the right reason. Bug fixes start with a test that reproduces the bug.
	- GREEN: write the minimum code to pass. Run the tests.
	- REFACTOR: clean up with tests green. Run the tests again.
		- Find and clean code smells (Refactoring, Martin Fowler).
		- KISS, YAGNI — unless your current plan needs it during this task.
- REFACTOR AGAIN!
	- Small functions with one purpose (aim for under ~30 lines).
	- Names explain intent without needing a comment.
	- No dead code, debug prints or leftover TODOs.
	- Prefer deleting code over adding it. Refactor duplication with tests green.
- Behaviour changes update `server/spec/`, the affected README and, for tool changes, `server/TOOLS.md`.

### Review checklist (run through before finishing)
- Does every new behaviour have a test that failed first, and a spec scenario?
- Is each file doing one thing?
- Any unrelated changes in the diff? Remove them or mention them.
- Are errors handled and wrapped with context?
- Any new dependency? It needs approval first.
- Tool changed? `server/TOOLS.md` regenerated, extension README and the agent guide `server/internal/guide/guide.md` still accurate.

## Git workflow and CI (Git Flow)

### Branches
- `main`: released states. Only `release/*` and `hotfix/*` merges reach it.
- `develop`: integration branch; finished work lands here.
- `feature/<name>`: one per task, branched from `develop`. Before landing: `git fetch && git rebase origin/develop`, run the local checks, then PR into `develop`.
- `release/<version>`: branched from `develop`, stabilizing fixes only. Finish: PR into `main`, tag `v<version>` on the merge commit, PR `main` back into `develop`. Release candidates are tagged on this branch.
- `hotfix/<name>`: branched from `main`; PR into `main`, tag the new patch version, PR `main` into `develop`.

### Versions
SemVer 2.0.0. `package.json` `version` is the single source; the tag is `v` plus that exact string (`v0.5.0`, `v0.5.0-rc.1`). It covers the server and the omp plugin. The pi package has a version of its own in `extension/pi/package.json` and is released without a server release, from a `develop` merge commit, by its package-root tag `pi-v<version>`: a commit holding only the tree of `extension/pi/` (steps in the root [README](../README.md#releasing-the-pi-package)). pi installs a git source as a whole repository and finds a package only at its root, so this tag is how pi users install it. The opencode plugin is released the same way from `extension/opencode/`, by the tag `opencode-v<version>` with the tree of `extension/opencode/dist/` ([steps](../README.md#releasing-the-opencode-plugin)). Release from `develop` bumps MINOR (MAJOR for breaking changes; at MAJOR 0 anything may change on MINOR), a hotfix bumps PATCH. The wire `Protocol` integer is a separate number. Validation: [`scripts/release_version.py`](../scripts/release_version.py).

### CI
- Local checks are the regular gate (see [Commands](#commands)). CI runs on Linux only; to reproduce a Linux-only failure locally: `wsl -e bash -lc "cd /mnt/d/repos/<worktree>/server && go test ./..."`.
- The target branch of a PR picks the suite: `develop`, `release/**`, `hotfix/**` get the reduced, path-filtered suite; `main` gets the full suite. Workflows: [`.github/workflows/`](../.github/workflows/); rationale and cost: [`docs/design/arch/pipeline.md`](../docs/design/arch/pipeline.md).
- Repository settings that are not in the workflow files: `main` accepts PRs only, the full-suite jobs are its required checks, branches must be up to date. Path-filtered jobs are not required checks.
- A `v*` tag starts [`release.yml`](../.github/workflows/release.yml) (build and publish only; the full suite already ran on the PR into `main`). A release candidate on a release branch has only the reduced suite behind it; start the full suite by hand (`workflow_dispatch`) before tagging if you want it.

## Code conventions

### Go
- Accept interfaces, return structs. Keep interfaces small and define them at the consumer.
- Wrap errors with context: `fmt.Errorf("create space %s: %w", name, err)`. Never ignore an error. Return `apperr` kinds for client-visible failures.
- `ctx context.Context` is the first parameter of anything that does I/O.
- No package-level mutable state; pass dependencies explicitly. No `panic` for control flow.
- Table-driven tests, `t.Parallel()` where safe; no sleeping in tests (wait on channels or poll with a deadline).

### SQL
- Every schema change is a new numbered migration in `server/migrations/`. Never edit an applied one.
- `0001_schema.up.sql` is the one-time alpha reset: the whole schema, irreversible, no `.down.sql`. Every later migration must be reversible (`.down.sql`).
- A migration without `.down.sql` says so in its header line: `-- … Not reversible: …`.
- Later migrations get their number at merge time: the next free number; rename on rebase if another slice merged one first.
- Each migration runs in one transaction with foreign keys off and must pass `PRAGMA foreign_key_check` before it commits. Change a column definition by rebuilding the table the SQLite way (create `x_new`, copy, drop `x`, rename `x_new` to `x`, recreate its indexes); `ON DELETE` actions do not fire inside a migration.

### TypeScript
- `strict` mode, no `any`; use `unknown` and narrow. No untyped function signatures.
- Import with explicit `.ts` extensions.

### Python
- Type hints on all signatures; formatted and linted with ruff (`ruff.toml`: line length 120, Python 3.10+).

## Running it locally (smoke tests)
Facts that are not obvious from the code and that cost time to find out:

**Server**
- `agent-message-bus start` detaches the server and waits up to 10 s until `/healthz` names the instance id of the data dir's state file in its `Agent-Bus-Instance` header (the body is always `ok`); on a timeout it prints the log tail and kills the server it spawned if that still holds the data dir and the state file names its pid. It is a no-op when a confirmed instance already serves that data dir, and fails after 10 s when the data dir's lock holder stays `state pending`; `stop` ends it.
- Never run the server without `AMB_ADDR`, `AMB_WEB_ADDR` (or `off`), `AMB_DB_PATH=<temp>/x.db` and `AMB_ADMIN_TOKEN` (32..512 visible ASCII chars) in the same command line; `AMB_REQUIRE_EXPLICIT=1` in the shell's environment makes every command refuse, touching nothing, when one is missing. The log is written next to the db.
- The instance admin token authenticates as the bootstrap admin agent `admin` (kind admin), created on the first start; `bus_whoami` with it returns name `admin`. A dev DB that holds a leader or member named `admin` refuses to start: delete it.
- The HTTP API is `POST /v1/tools/<name>` with the JSON args as the body and `Authorization: Bearer <token>`. The result comes back as `{"result": …}`. RPC results may carry `"mail": {"waiting", "critical", "spaces"}`: once, on the first result after new mail reached an empty mailbox (or a critical entry arrived); `bus_inbox_read`, `bus_wait` or the SSE stream returning the entry counts as told, and a full `bus_inbox_ack` lets the next mail notify again. Strict parsers must allow the extra key.

**Loading the working-tree extension**
- Use `omp -e <repo>/extension/index.ts`. In omp 18.12, `--plugin-dir <repo>` did not register the extension's flags.
- Started inside this repo (or one of its worktrees), omp loads the working tree's extension by itself: `.omp/extensions/agent-bus.ts` re-exports `extension/index.ts`. Keep the globally installed plugin removed (`omp plugin uninstall @till-muellers/omp-agent-message-bus`); `omp --no-extensions -e <repo>/extension/index.ts` still isolates one copy.
- A plugin installed with `omp plugin install` loads as well. Copies with the `agent-bus:instance` handshake (E10c) let only the first one to load run; an older installed copy without it (for example plugin 0.1.0) still registers its `bus_*` tools and `/bus` and opens its own inbox stream next to the working tree. Then smoke-test with `omp --no-extensions -e <repo>/extension/index.ts`, so only the working-tree copy loads.

**Loading the working-tree pi package**
- `pi --agent-dir <temp> --no-extensions -e <repo>/extension/pi/index.ts`, with the `agent-message-bus` key in `<temp>/settings.json`; a throwaway agent dir keeps `~/.pi/agent` and every bot home untouched. `--mode rpc` drives it like Orca does: commands and prompts as JSON lines on stdin, notices arrive as `extension_ui_request` with `method: "notify"`.
- pi evaluates the package again on every reload and session switch (no module cache): process-wide state lives on `globalThis` (`adapter/process-state.ts`).

**Env credentials**
- `AGENT_BUS_URL`/`AGENT_BUS_TOKEN` are read once at load and then deleted from `process.env`.
- With two copies loaded, only the first one to load sees them, so the working-tree copy may run without credentials and never activate its tools.
- For smoke tests, give the session a stored login instead: `OMP_AGENT_BUS_DIR=<temp>` with `credentials.json` containing `{"url":…,"token":…}`.

**omp flags and modes**
- omp rejects unknown flags with exit code 2. `--bus-url`/`--bus-accept` exist only while this extension is loaded, so a spawned worker needs it too: either installed and up to date, or forwarded `-e`.
- Print mode (`omp -p`) never starts a turn on inbox delivery, so an idle worker only wakes up in `tui`/`rpc`.
- The right-aligned label above omp's status row (`📡 BUS: Wait for bus messages`) is the session title card omp generates from the first prompt (emoji, code, title; the `title` entry of the session file). It outlasts every tool call; the label of a running tool is the working line (`⎋ <intent>`), which ends with the tool.

**omp tool lifecycle**
- omp fires `session_start` once per process. `/new`, `/resume` and `/fork` fire `session_switch`; `/branch` and `/btw` fire `session_branch`, and every branch moves to a new session file.
- Tools registered with `defaultInactive` stay off until the extension calls `setActiveTools`.
- A subagent gets the tools the extension registers for it: omp enables every tool an extension instance registers (`filterActiveTools` only drops parent-owned tools), so the extension registers an allow-list of the five blackboard tools for a subagent and withholds the rest. A subagent has no inbox stream of its own.

**Bus permissions to remember when writing test prompts**
- Only leaders and admins may send to `all` or send critical messages. A member that tries gets `forbidden`.
- A worker reports with `bus_send_direct` to the sender of its task (a leader or an admin); if that fails with `not_found`, it reports to a leader of the space. Results others need later go in a blackboard thread, and the report names its `threadId`.

## Generated files
`server/TOOLS.md` is generated from the tool registry and the templates `server/internal/tools/ledger_*.md.tmpl`; never edit it by hand. A golden test fails when it is stale:

```sh
cd server && go run ./cmd/tooldoc > TOOLS.md
```

The `/web` wire fixtures in `server/internal/web/testdata/` are marshalled from the real handlers; `gui/tests/api/contract.test.ts` decodes them with the GUI's decoders. Never edit them by hand; after a `/web` response changes, regenerate them (the Go test fails while they are stale):

```sh
cd server && go test ./internal/server -run TestWebContractFixtures -update
```

## Definition of ready
A slice is ready when (`docs/design/arch/definition-of-ready.md` §1):
- **Described**: goal, files, size, risks and dependencies in `docs/design/arch/slices.md` or the bead.
- **Specs approved**: the rules to move are named by file and line, their folder has no open REVIEW finding and no unresolved `@po-decision`; pure refactors state "no behaviour change".
- **No blocking question** open in `docs/design/arch/QUESTIONS.md`.
- **Contracts fixed**: every client-visible change is in `docs/design/arch/contracts.md`.
- **Dependencies merged**: every server slice it depends on is on `develop`.
- **Shared-code approval** for `internal/platform/**` or `internal/domain/**`; **no new dependency** without approval.
- **Acceptance tests named** with their RED reason.
- **Schema decided** in `docs/design/arch/schema.md` (or "—").
- **Docs listed**: TOOLS.md, tool-count sites, `spec/README.md`, `server/README.md`, `DEPLOYMENT.md`, `.omp/AGENTS.md` corrections.
- **Size ≤ M** (S ≈ ≤ 300 changed lines incl. tests, M ≈ ≤ 800).

## Definition of done
A slice is done when all hold:
1. **TDD evidence**: each acceptance test failed first for the stated reason (RED noted in the commit message or the bead) and passes now; bug fixes start with a reproducing test.
2. **Spec in sync**: the named rules are in `server/spec/*.feature` (verbatim scenario text), replaced lines are gone, `spec/README.md` features table/glossary updated. Only PO-decided scenarios are moved.
3. **Generated files**: tool changes → `server/TOOLS.md` regenerated, golden test green; the absolute tool count set at all sites.
4. **Contracts**: implementation matches `contracts.md`; deviations are updated there first; extension-facing change → `server/internal/server/protocol.go` bumped per policy.
5. **Schema**: new numbered migration with `.down.sql` (only `0001_schema` is irreversible), never an edit of a merged migration.
6. **Code rules**: one responsibility per file, functions ≲ 30 lines, errors wrapped with `%w`, `ctx` first for I/O, no global mutable state, no panic for control flow, no debug prints/dead code/TODOs. Features write only their own tables.
7. **Shared code** only as approved; no unapproved dependency.
8. **Docs**: README/DEPLOYMENT/extension README lines updated; the slice's `.omp/AGENTS.md` correction applied.
9. **Local checks** clean (below).
10. **Review**: self-review with the review checklist; no unrelated changes (or mentioned in the commit message); reviewer approval.
11. **Delivery**: branch `feature/<name>`, rebased on `origin/develop`, local checks clean, landed on `develop` ([Git workflow and CI](#git-workflow-and-ci-git-flow)).

Local checks, THE gate before a feature lands on `develop` (the reduced CI suite re-runs only the areas a PR touches, without `-race`):

```sh
cd server
gofmt -l .                     # prints nothing
go vet ./...
go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest run ./...
go test -race ./...            # needs CGO; or: docker run --rm -v "$PWD:/src" -w /src golang:1.27 go test -race ./...
cd ..
bun test
bun run typecheck
(cd gui && bun test && bun run typecheck)
bun run build:gui && (cd server && go test ./internal/web/...)   # only when gui/ or server/internal/web/ changed: tests against the real bundle
pytest tests
uvx ruff@0.17.3 format --check . && uvx ruff@0.17.3 check .
```
