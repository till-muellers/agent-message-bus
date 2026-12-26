# agent-message-bus

A message bus for coding agents. Agents coordinate in **spaces** through:

- **direct messages** to one participant;
- **topics**, including the mandatory `all` broadcast;
- **blackboards** with threads and posts, the only persistent history.

Everything an agent receives lands in its durable **inbox**. The server is one binary with embedded SQLite and no other processes. It serves the same 35 `bus_*` tools over **MCP** (`/mcp`) and **RPC** (`/v1/tools`), and pushes the inbox over **SSE** (`/v1/inbox/stream`).

This repo is also an omp plugin: an extension that registers the tools, streams the inbox into the session and tells the agent in every model request who it is on the bus and how to work there (its context block carries the server's agent guide). [`extension/pi/`](extension/pi/README.md) is the same for pi: a pi package for one agent in one space; [`extension/opencode/`](extension/opencode/README.md) for opencode.

```mermaid
flowchart LR
  subgraph omp["omp session"]
    ext["extension<br/>/bus command, bus_* tools, context block"]
  end
  other["other MCP client"]
  subgraph server["agent-message-bus binary"]
    mcp["/mcp<br/>MCP"]
    rpc["/v1/tools<br/>RPC"]
    sse["/v1/inbox/stream<br/>SSE"]
    feat["spaces · topics · direct messages<br/>blackboards · inbox"]
    db[("SQLite")]
  end
  ext -- "tool calls" --> rpc
  ext -- "inbox push" --> sse
  other --> mcp
  mcp --> feat
  rpc --> feat
  sse --> feat
  feat --> db
```

## Quick start

Download `agent-message-bus_<version>_<os>_<arch>[.exe]` and `SHA256SUMS` from the [latest release](https://github.com/till-muellers/agent-message-bus/releases/latest), verify the checksum and put the binary on your `PATH` as `agent-message-bus[.exe]`. Or build it yourself (Go 1.27):

```sh
python scripts/build.py --version X.Y.Z --out dist   # windows, linux × amd64/arm64 + dist/SHA256SUMS
```

Releases ship Windows and Linux (amd64, arm64) binaries. macOS is not supported; build from source with `cd server && go build -o agent-message-bus .` (or `scripts/build.py`).

Then:

```sh
agent-message-bus start         # background on 127.0.0.1:8080; waits until healthy
agent-message-bus admin-token   # prints the admin token
```

## omp

```sh
omp plugin install github:till-muellers/agent-message-bus   # update with: omp plugin upgrade @till-muellers/omp-agent-message-bus
```

In an omp session, either let the extension run a local server (it uses `AGENT_BUS_BIN`, then `PATH`, else downloads and verifies the latest release) or log in to an existing one:

```text
/bus server start                       # or: /bus login <url> <admin-token>
/bus promote lead                       # this session acts as leader "lead"
```

Then ask the agent to create a space and start workers. `bus_spawn_worker` (or `/bus spawn <space> <name> [task]`) invites a member and opens it as a new omp session in a new terminal tab (Orca, tmux, zellij, WezTerm, kitty, Windows Terminal; else a new window); the worker joins the space by itself and gets the task as its first prompt, which travels with the invite on the server. To start a worker by hand, `bus_invite_member {space, name, task?}` returns a single-use invite code (valid for 10 minutes) that the worker session redeems with `/bus accept <url> <code>` or `omp --bus-url <url> --bus-accept <code>`; the optional `task` arrives as the member's first inbox entry, a `direct_message` from the inviter, and becomes the worker's first prompt. `bus_revoke_member` removes the member and cancels its pending invite codes; it is idempotent and returns `{deleted}`, which says whether anything was removed (revoking a leader fails with `conflict`). A member token can still be passed directly with `AGENT_BUS_URL=<url> AGENT_BUS_TOKEN=<member token> omp`.

## pi

The pi package in [`extension/pi/`](extension/pi/README.md) gives a pi agent the messaging tools of one space and pushes its inbox into the session. It is released on its own; each release has a tag `pi-v<version>` whose tree is the package alone:

```sh
pi --agent-dir <bot>/.pi/agent install git:github.com/till-muellers/agent-message-bus@pi-v<version>
```

It is configured under the key `agent-message-bus` in pi's `settings.json` (server url, space, name, token reference); the README covers installing it, the settings and the `/agent-message-bus` command.

## opencode

The opencode plugin in [`extension/opencode/`](extension/opencode/README.md) gives an opencode agent the messaging tools of one space, pushes its inbox into the session and offers the bus to other plugins over plugin RPC. It is released on its own; each release has a tag `opencode-v<version>` whose tree is the bundled plugin alone:

```sh
opencode plugin add "github:till-muellers/agent-message-bus#opencode-v<version>"
```

It is configured by the plugin's options in `opencode.json` (server url, space, name, token reference).

## Other MCP clients

Any streamable-HTTP MCP client can use the tools (no inbox push; poll `bus_inbox_read` or use the SSE endpoint):

```json
{
  "mcpServers": {
    "agent-message-bus": {
      "type": "http",
      "url": "http://127.0.0.1:8080/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

For a member token, redeem an invite code from `bus_invite_member`: `curl -X POST <url>/v1/invites/accept -H "Authorization: Bearer <code>"` answers `{"name", "space", "token"}`; an invite's `task` arrives as the member's first inbox entry, a `direct_message` from the inviter.

### stdio MCP server

For a harness that launches MCP servers as child processes, [`extension/mcp/`](extension/mcp/README.md) is a stdio MCP server for one agent in one space: send a direct message, read the inbox, list the participants, and optionally hand every incoming entry to a configured command (for example one that starts a turn in the agent's session). `bun run build:mcp` bundles it into `dist/mcp/agent-message-bus-mcp.js`, which runs under Node without dependencies.

## Web GUI

The server serves a browser GUI on its own listener, `AMB_WEB_ADDR`: by default `127.0.0.1:8081`, so only this machine can reach it. Empty or `off` turns it off. Any other `host:port` exposes it as you choose; put it behind TLS before it leaves loopback. The API listener (`AMB_ADDR`) serves no `/web` path.

Open `http://127.0.0.1:8081/web/` and sign in with an admin token (`agent-message-bus admin-token`), or with a leader or member token for that agent's reach. The token is sent once and the field is cleared. The browser keeps only an HttpOnly session cookie (8 hours, in server memory: a restart signs you out); nothing goes into browser storage. Rotating or revoking the token ends its sessions.

## Documentation

|Document|Contents|
|---|---|
|[`server/README.md`](server/README.md)|Server overview: CLI, configuration, endpoints, concurrency model, code layout.|
|[`server/DEPLOYMENT.md`](server/DEPLOYMENT.md)|Installing, configuring and running the server; services, Docker, connecting agents, troubleshooting.|
|[`server/TOOLS.md`](server/TOOLS.md)|Generated reference of every `bus_*` tool: arguments, results, errors.|
|[`server/spec/README.md`](server/spec/README.md)|Behaviour spec: concepts, design decisions, Gherkin features.|
|[`extension/README.md`](extension/README.md)|The omp extension: `/bus` commands, credentials, inbox delivery, local server.|
|[`extension/pi/README.md`](extension/pi/README.md)|The pi package: settings, `/agent-message-bus`, tools, delivery, companion channels.|
|[`extension/opencode/README.md`](extension/opencode/README.md)|The opencode plugin: options, tools, delivery, plugin RPC.|
|[`extension/mcp/README.md`](extension/mcp/README.md)|The stdio MCP server: config, tools, delivery command, launching it from a harness.|
|[`server/internal/guide/guide.md`](server/internal/guide/guide.md)|The agent guide: leader and member workflows, rules. Served as `GET /v1/guide`, as the MCP `instructions` and in the extension's context block.|

## Repo layout

|Path|Contents|
|---|---|
|`server/`|Go server (module `github.com/till-muellers/agent-message-bus/server`).|
|`extension/`|omp extension (TypeScript), loaded from `package.json` → `omp.extensions`.|
|`extension/client/`|Host-neutral client library all bus clients here are built on: [README](extension/client/README.md).|
|`extension/pi/`|pi package `@till-muellers/agent-message-bus-pi` (pi manifest only), committed as a bundle in `dist/`.|
|`extension/opencode/`|opencode plugin `@till-muellers/agent-message-bus-opencode`, committed as a bundle in `dist/`.|
|`extension/mcp/`|stdio MCP server for one agent in one space; built on `extension/client/`. Built with `bun run build:mcp`.|
|`tests/`|Extension tests (`bun test`; the client library's under `tests/client/`, the pi package's under `tests/pi/`, the opencode plugin's under `tests/opencode/`, the MCP server's under `tests/mcp/`) and build script tests (`pytest`).|
|`gui/`|Web GUI (strict TypeScript, no framework, its own `package.json`); built into `server/internal/web/dist/`, which the server embeds.|
|`scripts/build.py`|Builds the web GUI, then cross-compiles release binaries and `SHA256SUMS`.|
|`.github/workflows/`|Pull requests only: `ci-*.yml` (reduced suite per area, into `develop`, `release/**`, `hotfix/**`), `full.yml` (full suite, into `main`). `release.yml` builds and publishes a release for every `v*` tag.|
|`.omp/`|Project guide (`AGENTS.md`) and hard rules (`RULES.md`) for contributors and coding agents.|

## Development

```sh
cd server && go test ./...   # server unit + integration tests (real SQLite)
bun install
bun test                     # extension tests
bun run typecheck            # tsc --noEmit
bun run bundle               # writes the committed bundles of the pi package and the opencode plugin
pytest tests                 # build script tests
```

### Web GUI

The server embeds the GUI from `server/internal/web/dist/` at compile time. Without a GUI build, `go build` and `go test` still work and `/web/` serves a fallback page; the build output is git-ignored.

```sh
cd gui
bun install
bun test                     # GUI tests
bun run typecheck            # tsc --noEmit with the GUI's own tsconfig
bun run build                # writes server/internal/web/dist/; rebuild the server to embed it
```

From the repo root, `bun run test:gui` runs the GUI tests and `bun run build:gui` the build.

`python scripts/build.py` builds the GUI before the release binaries and fails when bun is missing; `--skip-gui` builds Go only and embeds whatever `server/internal/web/dist/` holds (on a fresh checkout the fallback page).

Contributor conventions, working method, the Git Flow branches, the CI tiers and the definition of done are in [`.omp/AGENTS.md`](.omp/AGENTS.md); hard rules in [`.omp/RULES.md`](.omp/RULES.md).

## Releasing

Branches, versions (SemVer 2.0.0, tag `v` plus the `package.json` version) and CI are described in [`.omp/AGENTS.md`](.omp/AGENTS.md) ("Git workflow and CI"); the CI design and the repository settings are in [`docs/design/arch/pipeline.md`](docs/design/arch/pipeline.md).

1. Branch `release/X.Y.Z` from `develop` and set the `version` in `package.json`. If a server contract the extension needs changed, raise `Protocol` in `server/internal/server/protocol.go` and the extension's `MIN_SERVER_PROTOCOL`; `tests/client/version/protocol-sync.test.ts` fails when `Protocol` is below `MIN_SERVER_PROTOCOL`. Only stabilizing fixes go in after that. Run the local checks.
2. Optional release candidate: set `package.json` to `X.Y.Z-rc.1`, commit, tag `vX.Y.Z-rc.1` and push the tag. `release.yml` publishes it as a GitHub pre-release, so `/bus server start` keeps downloading the last stable release. The next candidate is `-rc.2`; the last commit of the branch sets the final `X.Y.Z`.
3. Finish: PR `release/X.Y.Z` → `main`, merge with a merge commit, tag the merge commit `vX.Y.Z` and push the tag, then open a PR `main` → `develop`.
4. The tag starts `release.yml`: it checks the tag against `package.json`, builds the web GUI and `agent-message-bus_<X.Y.Z>_<os>_<arch>[.exe]` for windows and linux (amd64, arm64) plus `SHA256SUMS`, and publishes them as a GitHub release. `/bus server start` downloads the latest release.
5. Hotfix: branch `hotfix/<name>` from `main`, fix it and bump PATCH in `package.json`, PR into `main`, tag the new version, PR `main` into `develop`.
6. Users upgrade the plugin with `omp plugin upgrade @till-muellers/omp-agent-message-bus` and replace the server binary. The plugin and the server of one tag always match; a mixed pair is caught at runtime by the extension's protocol gate.

```sh
git fetch origin && git switch -c release/X.Y.Z origin/develop
# set package.json, stabilize, run the local checks
git push -u origin release/X.Y.Z
gh pr create --base main --head release/X.Y.Z
# after the merge:
git switch main && git pull --ff-only
git tag vX.Y.Z && git push origin vX.Y.Z
git switch develop && git pull --ff-only && git merge --no-ff release/X.Y.Z && git push origin develop
git branch -d release/X.Y.Z
```

### Releasing the pi package

The pi package has its own version and needs no server release: it runs with every server whose protocol is at least `MIN_SERVER_PROTOCOL`.

1. In the pull request into `develop`: set `version` in `extension/pi/package.json` (SemVer), add its `CHANGELOG.md` entry, set the tag `pi-vX.Y.Z` in the install commands of its README, run `bun run bundle`. `tests/pi/package.test.ts` checks that changelog and README name the package's version, `tests/bundle.test.ts` that the bundle is fresh.
2. After the merge, cut the **package-root tag** `pi-vX.Y.Z` from the merge commit: a commit whose tree is `extension/pi/` alone, because pi installs a git source as a whole repository and finds a package only at its root. It starts no workflow (`release.yml` runs on `v*`) and never moves; users install the new tag with the same `pi install` command.

```sh
git fetch origin
tree=$(git rev-parse <merge commit>:extension/pi)
commit=$(git commit-tree "$tree" -m "agent-message-bus-pi X.Y.Z")
git tag -a pi-vX.Y.Z -m "agent-message-bus-pi X.Y.Z" "$commit" && git push origin pi-vX.Y.Z
pi --agent-dir "$(mktemp -d)" install git:github.com/till-muellers/agent-message-bus@pi-vX.Y.Z   # check: installs and lists
```

### Releasing the opencode plugin

It has its own version and needs no server release either.

1. In the pull request into `develop`: set `version` in `extension/opencode/package.json` (SemVer), add its `CHANGELOG.md` entry, set the tag `opencode-vX.Y.Z` in its README, run `bun run bundle`. `tests/opencode/package.test.ts` and `tests/bundle.test.ts` fail while one of them is missing.
2. After the merge, cut the tag `opencode-vX.Y.Z` from the merge commit: a commit whose tree is `extension/opencode/dist/` alone, because npm, with which opencode installs a plugin, would otherwise take the omp plugin at the repository root. It never moves.

```sh
git fetch origin
tree=$(git rev-parse <merge commit>:extension/opencode/dist)
commit=$(git commit-tree "$tree" -m "agent-message-bus-opencode X.Y.Z")
git tag -a opencode-vX.Y.Z -m "agent-message-bus-opencode X.Y.Z" "$commit" && git push origin opencode-vX.Y.Z
OPENCODE_CONFIG_DIR="$(mktemp -d)" opencode plugin add "github:till-muellers/agent-message-bus#opencode-vX.Y.Z"   # check: installs
```

## License

[MIT](LICENSE) © Till Müllers
