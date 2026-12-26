# pi adapter: the bus as a native pi extension

Bead `agent-message-bus-apn`. Status: C1, C2, PI1–PI5 and R1 built (branch `feature/pi-package`); distribution by package-root tag (§2.4); trial T1 recorded (§8.1).

Ask: a pi extension that makes the bus usable in pi the way the omp extension makes it usable in omp: natively, not through MCP, so that inbox entries reach a running session by themselves and wake an idle one. It is **generic**: it speaks the bus's own terms (spaces, participants, direct messages, topics, presence, inbox) and knows nothing about any team built on top of it. A team that wants its own words (rooms, a building, phone calls) writes a separate extension on top of this one; §6 draws the line.

Sources:
- `amb:<path>`: this repository at `origin/develop` 601f710 (2026-12-02, after PR #160 `bus_list_topic_subscribers`).
- `pi-docs:<file>`: pi 1.7.0 docs, `@earendil-works/pi-coding-agent/docs/` of the installed package; `pi-dist:<file>:<lines>`: its `dist/` (`core/agent-session.js`, `core/extensions/runner.js`, `config.js`).
- `orca:<path>`: `stablyai/orca` main 4ab0ca6, as cited in the research below.
- The first consumer's design and research: `till-muellers/hoard-of-knowledge` `administration/tillpc/orca-bot-team/pi-bus-extension.md` and `research/agent-message-bus.md` (2026-12-02). Their code facts about the bus and the omp extension are re-checked here against `amb:`.

Claims not observed in code are marked **[INFERENCE]**.

Feature files in this folder:

| File | Covers |
|---|---|
| `pi-config.feature` | the `agent-message-bus` key in pi's `settings.json`, layering and trust, token syntax and fallback, the config command and reload, identity check, inactive states |
| `pi-tools.feature` | tool set, fixed space, schemas, local `bus_wait`, approval hints |
| `pi-delivery.feature` | tools before stream, steer and wake, ack on consumption, one stream per agent, session end, stale topic messages |
| `pi-companions.feature` | `pi.events` channels for other extensions of the session, the call channel |

---

## 1. Scope

| In | Out |
|---|---|
| One bus identity per pi agent directory (or trusted project), read from pi's `settings.json` like any pi extension's settings; the `/agent-message-bus` config command | `/bus` command, invites (`/bus accept`, `--bus-accept`), `/bus promote`, login/logout at runtime |
| The messaging tools of one space: direct messages, topics, participants and presence, overview, `bus_wait` | Blackboards, space and membership management, admin and leader tools, `bus_spawn_worker` and the terminal launchers, a local server |
| Push delivery of the inbox into the session, ack after consumption | Subagents (pi has none built in) |
| A context block with identity and the server guide | TUI cards and renderers (Orca's pi host ignores them, `pi-docs:extensions.md` "Mode Behavior"); the status line |
| `pi.events` publishing and a call channel for companion extensions | Any team vocabulary, rooms, location rules, visit games, Orca mail |
| | Keeping a stopped pi process alive or restarting it: that is the harness platform's job (Orca's idle stop, a nudge service) |

Blackboards and management are left out because no pi consumer needs them yet, not because they cannot work: each is one row in the tool policy (§3.1) and needs nothing new in delivery, since thread posts and lifecycle notices already arrive through the inbox.

## 2. Configuration

The extension is configured exactly like any pi extension, following the harness cookbook recipe "pi: give an extension configurable settings" (`till-muellers/harness-customizations`, `skills/harness-cookbook/recipes/pi/plugin-config.md`, branch `docs/harness-cookbook`, checked against pi 1.7.0): one key in pi's own `settings.json`, pi's layering and trust, pi's secret syntax, problems reported as pi reports them. It adds no credential store and no config file of its own.

### 2.1 Settings key and layering

All settings live under the top-level key `agent-message-bus` (the extension's name; pi's own keys are camelCase, so a hyphenated key cannot collide) in pi's two `settings.json` files (`pi-docs:configuration.md`, `pi-docs:settings.md`):

| Scope | File | Applies |
|---|---|---|
| Project | `<cwd>/.pi/settings.json` | only when the project is trusted; pi asks before loading it, or follows `defaultProjectTrust`, a saved decision or `--approve`/`--no-approve` |
| User | `<agent-dir>/settings.json`, `<agent-dir>` = `~/.pi/agent` unless `--agent-dir` or `PI_CODING_AGENT_DIR` moves it | always |
| Fallback | `AGENT_BUS_URL` for `serverUrl`, `AGENT_BUS_TOKEN` for `token` (§2.2) | when neither file sets the key |

- The extension reads `pi.getSettings()["agent-message-bus"]` in `session_start`, never in the factory: `pi.getSettings()` throws during extension loading, and `session_start` fires after every point at which pi re-reads the files (`startup`, `reload`, `new`, `resume`, `fork`). pi's built-in `codemode` extension reads its settings the same way.
- pi does the layering; the extension never merges these files or opens them for reading. pi deep-merges project over user: objects key by key, scalars and arrays from the project replace the user's. An untrusted project's file is left out of `getSettings()` entirely.
- Identity therefore follows the agent directory, which only that agent loads, unless a trusted project sets other values. Several agents on one machine share one installed copy; each has its own agent directory (Orca bots run `pi --agent-dir <bot>/.pi/agent`).

```json
{
  "agent-message-bus": {
    "serverUrl": "https://bus.example.org",
    "space": "demo",
    "name": "worker-1",
    "token": "${WORKER_1_BUS_TOKEN}"
  }
}
```

| Key | Required | Meaning | Example |
|---|---|---|---|
| `serverUrl` | yes (or `AGENT_BUS_URL`) | Base URL of the bus server | `https://bus.example.org` |
| `space` | yes | The one space this agent works in; every tool acts there | `demo` |
| `name` | yes | The agent's name on the bus; must equal `bus_whoami.name` | `worker-1` |
| `token` | yes (or `AGENT_BUS_TOKEN`) | The agent's bus token, a literal or an environment reference (§2.2) | `${WORKER_1_BUS_TOKEN}` |
| `tools` | no | The subset of §3 to register, by bus name; default all of §3 | `["bus_send_direct", "bus_wait"]` |
| `exposure` | no | pi tool exposure of the registered tools: `direct` (declared to the model) or `deferred` (callable by other tools, found by `tool_search`, not declared); default `direct` | `deferred` |
| `guide` | no | `server`: the context block carries the server guide; `off`: identity only; default `server`. With `exposure: deferred` the guide is left out whatever this says (§4.3). | `off` |
| `replyHints` | no | Whether an entry's envelope ends with the bus tool call that answers it; default `true` | `false` |
| `staleTopicMessages` | no | `deliver` or `ack-unseen` (§4.6); default `deliver` | `ack-unseen` |

The key's schema is TypeBox with every property optional and `additionalProperties: false`, compiled once (`typebox/compile`, which pi maps for extensions). Problems are reported as pi reports its own: one warning per problem, `agent-message-bus.<path>: <message>`, through `ctx.ui.notify(…, "warning")` when `ctx.hasUI`, else `console.error`. The extension never throws because of configuration, since a throw would disable it ("Failed to load extension").

| State | Effect |
|---|---|
| No `agent-message-bus` key in either file and no fallback variable set | Inactive: no tools, no stream, no notice. One shared install can serve agent directories with and without a bus identity. |
| The key fails the schema (unknown key, wrong type, bad value), or a required key is missing after the fallback | Inactive; one warning per problem naming `agent-message-bus.<path>`, never a value. |
| The token does not resolve (§2.2) | Inactive; a warning naming the unset variable, never the token. |
| Server unreachable at start | Tools stay inactive; the start is retried with the inbox backoff (1 s doubling to 30 s) until it succeeds or the session ends. |
| Server protocol below the core's `MIN_SERVER_PROTOCOL` (2 today, `amb:extension/lib/version/server-protocol.ts`) | Inactive; the core's "too old" notice. |
| `bus_whoami` fails with `unauthenticated` | Inactive; notice "token rejected". |
| `bus_whoami.name` differs from `name`, or `space` is not among `bus_whoami.spaces` | Inactive; notice naming both names or the space. A token copied to the wrong agent never acts under another name. |

### 2.2 The token

`token` is a config value in pi's secret syntax, as `apiKey` in `models.json` and `env`/`headers` in `mcp.json` (`pi-docs:models-configuration.md`, `pi-docs:mcp.md`):

| Form | Resolves to | Belongs in |
|---|---|---|
| a literal | itself | the user file only, which never reaches git |
| `$NAME` or `${NAME}`, also inside a longer string | the environment variable `NAME`; `$$` is a literal `$`, `$!` a literal `!`; an unset or empty variable leaves the whole value unresolved | either file; the only form a project file (usually committed) may hold |
| `!command` | rejected with a warning | nowhere |

pi resolves this syntax with `resolveConfigValue` (`pi-dist:core/resolve-config-value.js`), which 1.7.0 does not export; the adapter reimplements the literal and `$` parts as the recipe shows, with tests pinning pi's cases. `!command` is how pi reaches OS credential stores, which the cookbook rules out, so it is refused rather than taken as a literal.

When neither file sets `token`, the extension falls back to `AGENT_BUS_TOKEN`, and `serverUrl` to `AGENT_BUS_URL`: pi's own order for provider credentials, configured value before the environment variable (`pi-docs:models.md`). The names are the bus's existing variables, which the omp package reads too (`amb:extension/lib/session/env.ts`); the README states the order. Like the omp package, the extension reads the two variables once at load and removes them from `process.env`, so commands the agent runs do not inherit them; a value that names `${AGENT_BUS_TOKEN}` resolves against the captured value.

The resolved token is kept in memory only and never written to the session, the context block, a notice, a log line or a `pi.events` payload.

### 2.3 Changing settings and reloading

pi does not watch `settings.json`; changes apply on `/reload`, a new session or a new process. `/reload` is a built-in TUI command: in RPC mode, as pi runs under Orca, the text `/reload` goes to the model as a prompt and reloads nothing. The extension therefore registers its own command, as the recipe does:

| Command | Effect |
|---|---|
| `/agent-message-bus` | Shows the effective settings and the connection state; the token only as `<set>` or `<unset>`. |
| `/agent-message-bus set <key> <value> [--project]` | Read-modify-write of the `agent-message-bus` key only, every other key of the file kept: strips a UTF-8 BOM, parses the value as JSON or else as text, validates the resulting key against the schema before writing, writes with two-space indentation, then `await ctx.reload(); return;` so `session_start` reads the change. Writes the user file (`getAgentDir()/settings.json`), or with `--project` the project file (`<cwd>/<CONFIG_DIR_NAME>/settings.json`), and that only when `ctx.isProjectTrusted()`. |
| `/agent-message-bus reload` | `await ctx.reload(); return;` after a hand edit, for RPC hosts where `/reload` does not reach pi. |

A value given to `set` is recorded in the session log, so the README tells users to set `token` as a reference (`/agent-message-bus set token ${WORKER_1_BUS_TOKEN}`), never as a literal. A `--project` write creates `.pi/settings.json`, which makes pi ask for trust at the next start in that folder. `getAgentDir()` is called in the handler, never at module load: `--agent-dir` sets `PI_CODING_AGENT_DIR` only after modules load (`pi-dist:config.js:505-523`).

### 2.4 Deployment

The pi package is `@till-muellers/agent-message-bus-pi` in `extension/pi/` (§7.2), with a pi manifest only:

```json
"keywords": ["pi-package"],
"pi": { "extensions": ["./index.ts"] },
"peerDependencies": { "@earendil-works/pi-coding-agent": "*", "typebox": "*" }
```

The package has no runtime dependencies; pi supplies its SDK and `typebox`, which are `"*"` peer dependencies and never in `dependencies` (`pi-docs:packages.md`). At runtime the adapter imports `getAgentDir` and `CONFIG_DIR_NAME` from `@earendil-works/pi-coding-agent` and its schema from `typebox`. Both are also `devDependencies` for types and tests (approved by Till, 2026-12-04); the tests build settings with pi's exported `SettingsManager.create(cwd, agentDir, { projectTrusted })`, so they get pi's own merge and trust rules, as the cookbook recipe does. The package is a bun workspace of the repository root (hoisted linker), so one `bun install` at the root serves both packages and `tests/pi/`. While developing, an agent loads a checkout by path (`pi -e <checkout>/extension/pi/index.ts`, or `pi install <checkout>/extension/pi`); pi neither copies nor installs a local path.

**Distribution: from git, by package-root tag.** Till's rule (2026-12-04, harness cookbook `SKILL.md` "Rules that hold in every recipe") replaces the GitHub Packages registry this section named before: consumers install from a machine-independent git source with pi's own command (`pi install git:github.com/<owner>/<repo>@<ref>`), never from a registry and never from a local path except while developing. The package lives in a subfolder, and pi 1.7.0 has no git form for one:

- `pi install git:…@<ref>` clones the whole repository into `<agent-dir>/git/<host>/<path>` and runs `npm install` there (`pi-dist:core/package-manager.js` `installGit`); `parseGitUrl` (`pi-dist:utils/git.js`) knows `@<ref>` and nothing for a path inside the repository.
- The installed package's resources come from the root `package.json`'s `pi` key, else from the conventional folders `extensions/`, `skills/`, `prompts/`, `themes/` at the root (`collectPackageResources`). The root is the omp package (`omp` key, `extension/` folder), so pi finds nothing to load.
- The object form of a `packages` entry (`{source, extensions: [...]}`) only narrows what the package declares (`applyPackageFilter` over `collectManifestFiles`); it cannot point at `extension/pi/index.ts`.
- A `pi` key in the root `package.json`, or a root `extensions/` folder that re-exports the package, would make the root a mixed omp and pi package, which the cookbook rules out.

None of the forms pi 1.7.0 offers fits the rules as they are. The options were:

| Option | How a consumer installs | Cost |
|---|---|---|
| A. Release tags of the package's own tree | `pi install git:github.com/till-muellers/agent-message-bus@pi-v<version>`: the release workflow runs `git subtree split --prefix extension/pi` and tags the resulting commit, whose root is the pi package | one release step and a second tag namespace in this repository; the split tree must hold everything the package imports (it does: §7.2 layout rule) |
| B. A repository of its own | `pi install git:github.com/till-muellers/agent-message-bus-pi@v<version>`, mirrored from `extension/pi/` by CI or moved there | a second repository and a sync, or a cross-repository move of the host-neutral modules the omp package imports |
| C. The pi package becomes the repository root | `pi install git:github.com/till-muellers/agent-message-bus@v<version>` | only after X1 retires the omp package (§8); until then the root is the omp package |

**Chosen: A** (2026-12-04, few repositories, as `till-muellers/harness-customizations` releases its pi package `pi-orca-tools`, tag `pi-orca-tools-v0.1.0`). Every release gets, besides `v<version>`, the tag `pi-v<version>` on a commit whose tree is `extension/pi/` of the `main` merge commit tagged `v<version>` (`git commit-tree "$(git rev-parse v<version>:extension/pi)"`); on the release branch beforehand the package's version, its `CHANGELOG.md` heading and the tag in its README are set, so the tagged tree documents itself. Steps: root `README.md` "Releasing". The tag matches no workflow (`release.yml` runs on `v*`). A consumer installs:

```sh
pi --agent-dir <bot>/.pi/agent install git:github.com/till-muellers/agent-message-bus@pi-v<version>
```

pi then checks the tag out and runs its dependency install in the clone (`npm install --omit=dev --legacy-peer-deps` with npm), which fetches nothing: the package has no `dependencies`, its peers are pi's and dev dependencies are left out. Checked on 2026-12-04 with a tree built locally from this branch, served over `git://` from a local `git daemon`, installed into a throwaway `--agent-dir` (§7.4 "Live smoke"). pi identifies a git package by its repository without the ref, so this repository can hold one pi package per consumer scope; a second one would need the switch `harness-customizations` describes (the root becomes one pi package with package filters).


## 3. Tools

### 3.1 Registration

- At `session_start` the extension fetches `GET /v1/tools` and registers the tools of §3.3 that the server serves and `tools` selects. A tool the server does not serve (an older server without `bus_list_topic_subscribers`) is not registered.
- Name, description and JSON Schema come from the server's registry, so the server stays the single source of every tool's text; pi validates plain JSON Schema (`pi-docs:extensions.md` "Tool parameter schemas"), so no zod conversion. Two schema edits:
  - `space` is removed from every schema and filled from the configuration on each call. A model that sends `space` anyway gets `invalid`.
  - `critical` is removed when the identity's role in the space is `member`: the server would refuse it with `forbidden` (`amb:server/spec/topics.feature` "Sending to a topic", `direct-messages.feature`).
- `bus_wait` is the extension's own tool (§3.4) with the server tool's name.
- `bus_inbox_ack` is never registered: the extension owns the acknowledgement (§4.3). `bus_inbox_read` is not registered: push delivery and `bus_wait` cover it.
- Each tool carries MCP `annotations` (`pi-docs:extensions.md` "Tool Exposure"), so a permission extension such as `@pi-kit/permissions` can decide which calls run unasked: reads and `bus_wait` `readOnlyHint: true`; sends and topic creation `readOnlyHint: false, destructiveHint: false, openWorldHint: true` (they reach other agents); subscribe and unsubscribe `readOnlyHint: false, destructiveHint: false, idempotentHint: true`; `bus_close_topic` `destructiveHint: true` (table in `pi-tools.feature`). **[INFERENCE]** whether `@pi-kit/permissions` reads annotations or only tool names is unverified; names are stable either way.
- `exposure` from the configuration applies to all registered tools. `deferred` lets a companion extension (§5) wrap them in its own tools through `ctx.executeTool()` while the model sees only the companion's tools.
- Results: send receipts are rendered as the core's receipt text (`Delivered to worker-2.`, `Queued for worker-2; it is not connected right now.`, core `render/send-receipt.ts`); `bus_wait` entries as envelopes; other results stay compact JSON; errors read `<code>: <message>` (`amb:server/TOOLS.md` "Errors").

### 3.2 Common precondition

Every tool below exists only while the extension is active (§2.1): the configuration is valid, the token is accepted and the identity matches. "Precondition" lists what the call itself needs. A failed precondition returns an error result and changes nothing; the bus checks the rule and the extension passes its error through unchanged.

### 3.3 Tool ledger

Descriptions are the server's (`amb:server/TOOLS.md`), quoted here as of 601f710; `bus_wait`'s is the extension's own.

| Tool | Description (model-facing) | Parameters | Precondition | Postcondition |
|---|---|---|---|---|
| `bus_send_direct` | Sends a message to one participant of the space; use bus_send_topic for several. You cannot message yourself, and an admin that has not joined the space is not a participant. Receipts show `live` or `queued` (not connected). | `to`: participant name; `body`: 1..65 536 bytes; `critical`: leaders and admins only | `to` is a participant of the space and not the caller; `body` within limits | Exactly one inbox entry `direct_message` waits for `to`; the result is the receipt `to: live` (connected) or `to: queued`. |
| `bus_list_topics` | Lists open topics with the caller's subscription state. | none | none | Returns `[{name, createdBy, subscribed}]`. Nothing changes. |
| `bus_create_topic` | Opens a topic and subscribes you. Nobody else is notified: tell them the topic name. | `topic`: name, `^[a-z0-9][a-z0-9_-]{0,62}$` | No open topic of that name in the space | The topic is open and the caller subscribed; nobody else is told. |
| `bus_subscribe_topic` | Subscribes you to the topic; idempotent. `all` needs no subscription and cannot be subscribed or unsubscribed. | `topic` | The topic is open and not `all` | The caller is subscribed; later messages to the topic reach it, earlier ones never do. Subscribing again changes nothing. |
| `bus_unsubscribe_topic` | Stops topic deliveries to you; idempotent. `all` cannot be unsubscribed. | `topic` | The topic is open and not `all` | The caller is not subscribed; entries already in its inbox stay. Unsubscribing again changes nothing. |
| `bus_send_topic` | Sends a message to every subscriber of the topic except you; every participant gets `all`. Receipts show each subscriber as `live` or `queued` (not connected). | `topic`; `body`: 1..65 536 bytes; `critical`: leaders and admins only | The topic is open; `all` only for leaders and admins; `body` within limits | Each subscriber other than the caller at this moment gets one `topic_message` entry; the result lists each with `live` or `queued`. Subscribers who join later never get it. |
| `bus_list_topic_subscribers` | Lists who the topic reaches now, you included when subscribed, with whether each is connected, in the order of bus_list_participants; `all` lists every participant. No message history. | `topic` | The topic is open | Returns `[{name, role, connected, offlineSince?}]`. Nothing changes. |
| `bus_close_topic` | Closes the topic, notifies subscribers and drops all subscriptions; the name can be reused. `all` cannot be closed. | `topic` | The caller created the topic, or leads the space, or is an admin; not `all` | The topic is gone with all its subscriptions; each former subscriber gets one `topic_closed` entry. |
| `bus_list_participants` | Lists the space's admins, leaders and members, in that order, with whether each is connected. `offlineSince`: since when a participant has had no inbox stream and no bus_wait. | none | none | Returns `[{name, role, connected, offlineSince?}]`. Nothing changes. |
| `bus_space_overview` | Shows one space at a glance: you and your role, the participants and whether each is connected, open topics with your subscriptions, blackboards and the 10 most recently active threads. | none | none | Returns the overview. Nothing changes. |
| `bus_wait` (local) | Waits for an inbox entry instead of ending your turn: returns as soon as one matches, or `[]` after `timeoutSeconds`. Entries that do not match still reach you as usual; one arriving during the wait ends it early with `[]` and follows right after. | `timeoutSeconds`: 1..300, default 30; `from`: sender name; `threadId`: thread | none | Returns the matching entries as the same envelopes push delivery shows (they count as consumed, §4.3), or `[]`. Never acknowledges by itself; never takes the stream slot. |

`bus_wait` keeps the server's schema without `after` (the model never sees entry ids), like the omp tool (`amb:extension/lib/tools/wait-tool.ts`). `threadId` stays although blackboard tools are not registered: thread posts of threads the agent subscribed to elsewhere still arrive.

### 3.4 Local `bus_wait`

pi has no `interruptible` tool flag, so the omp mechanism (the host aborts the tool's signal when an aside or steer is queued, `amb:extension/lib/tools/wait-tool.ts:93-97`) does not carry over. The behaviour does, from inside the ledger:

1. With the session's stream open: held entries matching the filter return at once; else the call waits in the ledger for the next matching entry (core `delivery/waiters.ts`).
2. When the ledger hands any other entry to the session during the wait (class `queue` or `interrupt`), the wait ends with `[]`; the entry is steered and lands right after the tool result (pi delivers a steer after the current tool calls, `pi-docs:extensions.md` `pi.sendMessage`). `deferred` entries do not end it.
3. Without an open stream (another session holds it, §4.4): the call is forwarded to the server's `bus_wait`, and what it returns is claimed in the ledger, exactly as the omp tool does. The adapter forwards in slices of at most 20 s until the call's deadline, so no request idles longer than Node's fetch and proxies on the way allow.

## 4. Automatic behaviour

### 4.1 Session start

At every `session_start` (`startup`, `reload`, `new`, `resume`, `fork`; pi rebinds the extension instance for each, `pi-docs:extensions.md` "Lifecycle Overview"):

1. Read the configuration and resolve the token (§2); probe `GET /healthz` for the protocol; `bus_whoami` for the identity; read the guide (`GET /v1/guide`, unless `guide: off`) and the participants into the identity cache.
2. Register and activate the tools (§3.1).
3. Only then open the inbox stream. An entry must never start a run whose tool list lacks the bus tools; the omp extension learned this the hard way (ddcac31, `amb:extension/lib/connection/connection.ts` "The context block must be ready and the tools active before a streamed entry can start a turn").
4. Every start begins with a new ledger (core `delivery/inbox-ledger.ts` invariants): entries the previous instance handed over but never got consumed replay from the server and are delivered again.

### 4.2 Delivery into the session

Each entry becomes a pi custom message (`customType: "agent-bus"`, `display: true`, content = the core envelope, `details: {entryIds, entries}`; core `render/details.ts`). The envelope carries the real sender, the space, the channel (direct, `topic #<name>`, thread) and `CRITICAL` when set, from the entry's fields, never from its body; the body is escaped (core `render/envelope.ts`, `escape.ts`). With `replyHints: false` the envelope ends after the body. With the space removed from the schemas (§3.1), a reply hint names no space: `bus_send_direct {to: "<from>"}`.

The mechanism depends on the server's delivery class (`amb:docs/design/specs/mail/delivery-class.feature`) and pi's run mode:

| Class | `tui`, `rpc` | `print`, `json` while busy | `print`, `json` while idle |
|---|---|---|---|
| `interrupt` | `steer` + `triggerTurn: true` | `steer` | `nextTurn` |
| `queue` | `steer` + `triggerTurn: true` | `steer` | `nextTurn` |
| `deferred` | `nextTurn` | `nextTurn` | `nextTurn` |

- `steer` with `triggerTurn: true` covers both states without a race: pi steers when it is streaming and starts a run when it is idle, deciding by its own state at the moment of the call (`pi-dist:core/agent-session.js:1955-1993`). A busy session gets the entry after the current tool calls, before the next model call; an idle one wakes. `ctx.isIdle()` is not consulted for the choice.
- pi has no `aside` and no mid-batch interrupt, so `interrupt` and `queue` differ only in the envelope's `CRITICAL` mark. **[INFERENCE]** `ctx.abort()` would cancel the running turn and lose its work; it is not used.
- Under Orca's pi RPC host a run started by an extension while idle opens its own turn (`orca:src/main/pi/rpc/rpc-turns.ts:129-138`), so idle wake works as long as the pi process lives.
- Post coalescing stays as in the core: while busy, `queue` thread posts to one thread are held 1.5 s and handed over as one message (core `delivery/post-notices.ts`).

### 4.3 Acknowledgement on consumption

pi fires `context` before each model call with the conversation's messages (`pi-dist:core/extensions/runner.js:1020-1032`, a structured clone of the agent messages, system messages removed). The `agent-bus` messages among them name their entries in `details.entryIds`; the core marks them consumed and acks `upTo` the highest contiguous consumed id (core `delivery/consumption.ts`, `acker.ts`). An entry is deleted on the server only after a model request contained it, so nothing is lost when the process ends between delivery and the next model call. **[INFERENCE]** `details` survive into the `context` event unchanged; the first test of slice PI2 confirms it against pi.

The same handler puts the context block first (core `context/context-block.ts`, `context-handler.ts`): a non-stored custom message, rebuilt only when its text changes, with the core's identity lines (for a member: name, server, space and its leaders), the pi host lines and, with `guide: server`, the server guide. The pi host lines replace omp's `OMP_LINES`: "Nothing to do? End your turn: bus entries start a turn by themselves. Use bus_wait only to wait for a specific reply.", "Every bus tool acts in space `<space>`." and "Use the bus tools, not curl." (omp's "Your token is not in the shell" is not repeated: a `${NAME}` token stays in the environment, as pi leaves every variable its config values name.) The server guide describes the whole bus, including tools this extension does not register; PI5 adjusts its wording (§7.4).

With `exposure: deferred` the model has no bus tool, so the block names none: the host lines shrink to "Nothing to do? End your turn: bus entries start a turn by themselves.", and the server guide is neither loaded nor sent, whatever `guide` says, since it is written around the bus tools. The identity lines stay. In pi they name no tool: the configured space is always among `bus_whoami.spaces` (§2.1), so the lines of a leader or admin without a space, which point to `bus_create_space` and `bus_join_space`, never occur. Who the agent is, who leads its space and that bus entries start a turn hold whatever tools the model reaches the bus through, and they are the generic package's part (§6: delivery and wake are generic; the companion owns only tool names, tool texts and guide framing). Leaving the block out instead would make every companion rebuild these facts from bus calls, so the block is reworded rather than dropped, and no setting switches it off.

### 4.4 One stream per agent

The server keeps one stream slot per agent, not per token, and refuses a second stream with `409 conflict` (`amb:server/spec/inbox.feature` "One live inbox stream per agent").

| Stream result | Effect |
|---|---|
| Open | Entries flow; backoff resets on each delivery. |
| Ended, network error, 5xx | Reconnect after 1 s, doubling to 30 s (core `delivery/inbox-loop.ts`). |
| `409 conflict` | One notice per streak: "another session is already connected as `<name>`; inbox not delivered here" (core `delivery/conflict.ts`). The loop keeps retrying with backoff, so this session takes over when the other ends. Tools keep working; `bus_wait` forwards to the server. `agent-bus:connection` publishes `conflict`. |
| `401`/`403` | The loop stops for good, the tools are deactivated, one notice "token rejected". |

Notices go through `ctx.ui.notify`; Orca's pi host drops them (`orca:src/main/pi/rpc/rpc-dialog-callbacks.ts:19,60`), so the `agent-bus:connection` event (§5) is the reliable signal for a companion.

### 4.5 Session end

At `session_shutdown` (any reason: `quit`, `reload`, `new`, `resume`, `fork`) the extension aborts the stream and stops the ledger. It sends an ack the ledger has already decided; held and unconsumed entries stay on the server and replay at the next start. The stream's end makes the agent `connected: false` with `offlineSince`. Subscriptions, membership and inbox are untouched: on the bus a subscription is durable and survives disconnects by design (queued delivery, replay on reconnect). Whether an agent should leave topics when it quits is team policy (§6).

### 4.6 Stale topic messages

`staleTopicMessages: ack-unseen` makes every `topic_message` and `topic_closed` entry whose `createdAt` is earlier than this process's first stream open consumed without handing it to the session; it is acked with the watermark. Direct messages and thread entries are always delivered. The default `deliver` keeps the bus semantics (everything queued while away arrives once). The option is generic: it uses only bus terms and suits any agent that treats topics as live talk; it is the seam a team needs for "you never hear what was said while you were away".

"First stream open of this process", not of the session instance: a `reload` or `new` inside a running process keeps what arrived while the process was up.

## 5. Companion extensions (`pi.events`)

Other extensions of the same session talk to this one over `pi.events` (`pi-docs:extensions.md` `pi.events`), never by holding the token themselves:

| Channel | Direction | Payload |
|---|---|---|
| `agent-bus:entry` | published | `{entry, deliverAs}` for every entry handed to the session (core `delivery/bus-events.ts`) |
| `agent-bus:connection` | published | `{state: "connected" \| "conflict" \| "retrying" \| "logged-out", agent, space}` |
| `agent-bus:instance` | both | the two-copy handshake: a second loaded copy defers to the first (core `bus-events.ts` `announceInstance`) |
| `agent-bus:call` | answered | `{tool, args, resolve(result), reject(error)}`: the extension calls `tool` with the session's identity, fills `space`, and settles the promise. Only the tools of §3.3 (whether or not `tools` registered them for the model) and only while active; otherwise `reject` with `unavailable`. |

The call channel exists because a companion acts outside tool calls, where `ctx.executeTool()` is not available (it is only in a tool's `execute`, `pi-docs:extensions.md` "Calling Other Tools"): in `session_shutdown`, `agent_end` or `before_agent_start`. The extension answers calls until its instance ends, so a companion's `session_shutdown` handler can still call the bus while the stream is already closed (tool calls do not need the stream).

## 6. Generic or team-specific

| Concern | Here (generic) | In a team's own extension |
|---|---|---|
| Identity, server, space, token | the `agent-message-bus` settings key in pi's layering (§2) | the deployed values (server URL, space, names, token references) in each agent's `settings.json` |
| Tool names and texts | bus names, server descriptions | domain names and texts (for example "enter a room" over `bus_subscribe_topic`), built with `ctx.executeTool()` over `exposure: deferred` tools |
| Delivery, wake, ack, `bus_wait`, 409 | all of it | nothing |
| Topic messages from before the start | `staleTopicMessages` option | choosing `ack-unseen` |
| Leaving topics when the agent quits | no: subscriptions are durable on the bus | `session_shutdown` with `reason: "quit"` → `agent-bus:call bus_unsubscribe_topic` |
| "In exactly one topic at a time" | no | unsubscribe the old topic before subscribing the new one |
| Who is "present" | `connected` / `offlineSince` as the bus reports them | what presence means in the team's story |
| Waking a stopped process, keeping it alive | no | harness platform (Orca idle stop setting, a nudge service, Orca mail) |
| Calling someone outside the bus (Orca mail) | no | a harness-platform extension |
| Random events on `agent_end` | no | the team extension, using `agent-bus:call` |
| Guide framing | server guide or none (`guide`) | its own text through `before_agent_start` |
| Envelope wording | the core envelope, reply hints switchable | reacting to `agent-bus:entry` (it cannot rewrite the envelope) |

The first consumer is the Orca bot team in `till-muellers/office`; its role-play extension maps its vocabulary onto the tools and channels above.

## 7. Porting plan

### 7.1 What the omp extension already has

About 1,650 of the 4,576 lines under `lib/` are host-neutral (counted on 601f710), called "the core" throughout this document: `lib/bus/` except `schema.ts` (257), `lib/delivery/` (824, of which only the mechanism table in `delivery-class.ts` is omp-specific), `lib/context/` (307, with omp's `OMP_LINES`) and the text parts of `lib/render/` (envelope, escape, entry label, details, send receipt, ISO time: 266). They import nothing from `@oh-my-pi/pi-coding-agent`. The omp-only parts are the session and credential handling (promote, accept, subagents, branch re-keying), the commands, spawn, launchers, local server, plugin version probes, zod schemas and the TUI cards and quoting (`render/quote.ts` takes omp's `Theme`). Where the core lives is §7.2.

### 7.2 Packages

Two rules of the harness cookbook (`skills/harness-cookbook/SKILL.md`, "Rules that hold in every recipe") decide the packaging (Till, 2026-12-04):

- A package is built for one harness. If another harness loads it as it is, that is welcome: it stays a package of its own harness, is used in the other one unchanged, and no separate package is made for the other harness.
- Base harness first, derivative package only where it pays. omp derives from pi, so the bus is built for pi and that package is installed in omp when it does everything there. A separate omp package exists only when omp's own features make the bus clearly simpler or more powerful in omp, and then it uses those features instead of rebuilding them. No omp feature is reimplemented inside the pi package to keep it generic.

**Target: one package, `@till-muellers/agent-message-bus-pi`** in `extension/pi/`, with a pi manifest only, the pi SDK and `typebox` as `"*"` peer dependencies and as devDependencies for types and tests (§2.4). It holds the pi adapter and the host-neutral modules of §7.1, moved there from the omp extension:

| Folder | Holds |
|---|---|
| `extension/pi/lib/` (host-neutral) | `bus/` (client, SSE, entry, errors, health), `delivery/` (loop, runner, ledger, waiters, acker, consumption, post notices, routing, sender reach, bus events, conflict), `context/`, `render/` text parts (envelope, escape, entry label, details, send receipt, ISO time), `process/runner.ts`, `version/server-protocol.ts`; no import of any harness SDK |
| `extension/pi/` (adapter) | `index.ts` wiring; `adapter/`: config loading and token resolution (§2), the config command, the start and identity check, tool registration, the pi mechanism table, the inbox wiring, the runtime of one session with the call channel |

Built so (C1): besides the modules above, the waiting of `bus_wait` (ledger, forwarded server wait, claims; from the omp `tools/wait-tool.ts`) moved to `lib/delivery/bus-wait.ts` and the participants lookup of the sender reach to `lib/delivery/sender-reach.ts`, since both adapters need them; the omp `wait-tool.ts` keeps only its tool definition (zod schema, `interruptible`). `JsonSchema` moved out of the omp `bus/schema.ts` to `lib/bus/json-schema.ts`, `SendKind` to `lib/render/send-receipt.ts`.

Since pi package 0.8.0 (Till, 2026-12-26: the bus's harness packages stay in this repository, each released on its own) the host-neutral modules are a folder of their own, `extension/client/`, which every bus client here imports by relative path. Its `session/` holds what was neutral in the adapter (config, ledger, tools, inbox, runtime) behind the interface `BusHost`, which `extension/pi/adapter/` implements. The pi package is installed as the bundle `extension/pi/dist/index.js`, so its tree still holds everything it needs, and its tag `pi-v<version>` is cut from a `develop` merge commit, independent of `v<version>`. This replaces, in §2.4 and here, the lockstep version, the location `extension/pi/lib/` and the published core package considered below.

**omp can load the pi package as it is.** omp 18.12.6 reads a package's `omp` manifest and falls back to its `pi` manifest (`omp:src/extensibility/plugins/installer.ts:70`, `plugins/manager.ts:629`, `extensions/directory-resolution.ts:69`), and resolves imports of `@earendil-works/pi-coding-agent` to its own API through a compatibility shim that also exports `getAgentDir` and `CONFIG_DIR_NAME` (`omp:src/extensibility/legacy-pi-coding-agent-shim.ts`; `omp:` = `@oh-my-pi/pi-coding-agent` 18.12.6 in this repository's `node_modules`; the cookbook's omp recipe confirms the same for omp 19.4.3). **[INFERENCE]** Whether `pi.getSettings()` in omp returns anything for the `agent-message-bus` key is unverified; omp keeps its settings in `config.yml` and plugin settings in its own lockfile, so trial T1 checks it first.

**What the omp package adds in omp through omp-only features**, compared with the pi package used in omp:

| omp feature the omp package uses | The pi package in omp |
|---|---|
| Delivery as `aside`: at the next step boundary without interrupting the running tool batch, waking an idle session (`omp-parity/omp-delivery.feature`) | `steer` with `triggerTurn`: in omp 19.4.3 a busy session gets the entry after the running tool batch, before the next model call, and an idle one starts a run (T1, §8.1) |
| `interruptible` `bus_wait`: omp aborts the wait when an aside or steer is queued | the ledger ends the wait itself (§3.4), which works in omp too |
| Subagents: blackboard allow-list, the main session's identity, attribution line, no stream of their own (`omp-parity/omp-subagents.feature`) | none: each subagent loads its own instance with the full tool set and the same identity; its stream is refused with 409 |
| Plugin settings: an `omp.settings` block in the manifest, set through `omp plugin config` and `/settings`, user values in omp's plugin lockfile, project values in `.omp/plugin-overrides.json` (cookbook `recipes/omp/plugin-config.md`) | none: omp 19.4.3 has no `pi.getSettings()`, so the pi package stays inactive in omp (T1, §8.1) |
| Tool presentation: `loadMode` essential/discoverable and `approval` tiers (`amb:extension/lib/tools/tool-policy.ts`) | pi `exposure` and `annotations`; omp's defaults for extension tools are `discoverable` and approval `exec` (`omp-parity/analysis.md` §2.4) |
| `/bus` command (login, accept, promote, spawn, server), `--bus-url`/`--bus-accept`, worker spawn with terminal launchers, local server, TUI cards and the status line | none |

The omp package is worth keeping if these features add enough in omp; that is Till's call after trial T1 (§8). Blackboard tools are not in this table: they are not omp-specific and belong in the pi package when a pi consumer needs them (§1).

**Until Till decides (§8),** the omp package stays as it is at the repository root (`files: ["extension"]`, installed from git) and imports the moved host-neutral modules from `extension/pi/lib/` by relative path, so the code exists once and no library package is made yet. The seams of §7.3 keep omp's behaviour unchanged.

**Only if the omp package stays** is a shared core library justified. Then the host-neutral modules move out of the pi package into `@till-muellers/agent-message-bus-core` (`extension/core/`), and both packages depend on it:

- a real dependency, not bundled: listed in `dependencies`, imported by package name, pinned to the exact version;
- published as JavaScript compiled by `tsc` with declarations, so any host loads it without transpiling a dependency (**[INFERENCE]** whether pi's loader would transpile TypeScript inside `node_modules` is unverified);
- no harness SDK in any form, not runtime, peer or dev;
- versions in lockstep with both harness packages, the root `package.json` the single source (`scripts/release_version.py`), a fitness test keeping them equal; distributed from git like its users (§2.4);
- each installed harness package gets its own copy ("Installed packages load with separate module roots", `pi-docs:packages.md`), which is harmless because the core holds no process-wide state the harnesses would share.

Each package is configured the way its harness configures any plugin, and none uses an OS credential store. The pi package follows pi's conventions (§2). The omp package keeps following omp's: its stored login in omp's agent directory (`PI_CODING_AGENT_DIR`, default `~/.omp/agent`, under `agent-message-bus/credentials.json`, `OMP_AGENT_BUS_DIR` overriding the folder; `amb:extension/lib/session/stored-credentials.ts`), the `/bus` command and the `AGENT_BUS_URL`/`AGENT_BUS_TOKEN` variables read once at load.

`tests/pi/` holds the pi package's tests against a fake pi API; the delivery and ledger tests move with their modules. `tests/layout.test.ts` gains these rules: `extension/pi/lib/` imports no harness SDK and nothing of either adapter; the pi package imports nothing outside `extension/pi/`; the existing folder graph holds inside each package.

### 7.3 Seams the host-neutral modules get

| Seam | Why | omp today |
|---|---|---|
| `Host.deliver(message, class, phase)` with the mechanism table supplied by the adapter | pi has no `aside` | table in `delivery-class.ts` stays in the omp extension unchanged |
| Ledger option `endWaitOnHandOver` | pi has no `interruptible` | `false`: omp keeps relying on `interruptible` |
| Envelope options `spaceInHints`, `replyHints` | pi hides `space`; companions may hide bus tools | both `true` |
| Host lines of the context block passed in by the adapter | `OMP_LINES` name omp's tool search and `xd://` | `OMP_LINES` stay in the omp extension |
| Stale-topic filter at the ledger's entry point | §4.6 | not set |
| Call handler for `agent-bus:call` | §5 | not registered (omp could add it later) |

Every seam keeps the omp extension's behaviour byte for byte; the existing tests stay green unchanged except for import paths.

### 7.4 Slices

Sizes as in `docs/design/arch/definition-of-ready.md` R11. Each slice is a `feature/<id>-<slug>` branch from `develop`, test first.

| Id | Slice | Size | Depends on |
|---|---|---|---|
| C1 | Create the pi package in `extension/pi/` and move the host-neutral modules of §7.2 into `extension/pi/lib/`; the omp package imports them from there; layout fitness rules. No behaviour change. | M | — |
| C2 | Seams of §7.3 with omp defaults; no behaviour change. | S | C1 |
| R1 | Distribution from git by package-root tag `pi-v<version>` (§2.4, superseding the GitHub Packages publish this row named before); release steps in the root README, install section of the package README. | S | C1 |
| PI1 | pi adapter: the `agent-message-bus` settings key read with `pi.getSettings()`, TypeBox schema, warnings, token resolution and fallback, the `/agent-message-bus` command with `ctx.reload()`, start sequence, identity check, tool registration with schema edits and annotations. No stream yet. | M | C2 |
| PI2 | Inbox: stream after tools, pi mechanism table, custom message, ack via `context`, context block, 409 and 401 handling, `session_shutdown`. | M | PI1 |
| PI3 | Local `bus_wait` with `endWaitOnHandOver` and the forwarded path. | S | PI2 |
| PI4 | `pi.events` channels, two-copy handshake, `agent-bus:call`, `staleTopicMessages`. | S | PI2 |
| PI5 | Docs and wording: `extension/pi/README.md`, root README, the guide's "Mail" section and `bus_wait`'s server description name pi next to omp (then regenerate `server/TOOLS.md`); live smoke in pi `rpc` under Orca. | S | PI3, PI4, R1 |
| T1 | Trial of the pi package in omp against the table of §7.2, `pi.getSettings()` first; result and recommendation for Till's decision (§8). | S | PI5 |
| X1 | Per Till's decision: keep the omp package, extract `@till-muellers/agent-message-bus-core` from the pi package with both packages depending on it and distribute them from git (§2.4); or retire the omp package (delete its code and tests, point omp users to the pi package). | M | T1 |

Live smoke (PI5): wake an idle agent by a direct message; steer a busy one; ack only after a model request carried the entry (kill the process before, see it replay); second session gets the conflict notice and keeps working tools; `ack-unseen` drops a topic message sent while the process was down; what Orca's chat shows for an extension-started run (research: only the assistant's answer and tool calls).

Run on 2026-12-04 in pi 1.7.0 `--mode rpc` (not yet under Orca) with a throwaway `--agent-dir` against a local bus built from this branch, the token as `${…}` reference, model `new-api/claude-haiku-5-5`: the tools registered and the stream opened; `/agent-message-bus` showed `active, inbox connected` and the token as `<set>`; a direct message to the idle session started a run that answered with `bus_send_direct`, and the entry was acknowledged after that run (the inbox was empty); a direct message sent during a `bash` call entered the same run after the tool result, before the next model call; a second process with the same identity got the conflict notice; `/agent-message-bus set replyHints false` wrote the user file, kept the token reference and reloaded, and the reloaded runtime reconnected with the new value. Release check (R1), same day: a bare clone of this branch got the tag `pi-v0.5.2` on a `git commit-tree` of `extension/pi/`'s tree and was served by `git daemon`; `pi --agent-dir <throwaway> install git:git://127.0.0.1:19418/till-muellers/agent-message-bus@pi-v0.5.2` cloned it, checked the tag out (a tree holding only the package) and ran its dependency install, which fetched nothing; `pi list` showed the package. Started without `-e`, pi loaded it from the install: the stream opened, `/agent-message-bus` showed `active, inbox connected`, and the model listed all 11 bus tools. Not run live: the replay after a kill between delivery and the next model request, `ack-unseen` (both covered by tests), and what Orca's chat shows.

## 8. Open decisions


- **Is the omp package worth keeping (after T1)?** The question is not whether the pi package can replace the omp package, but whether the omp package adds enough in omp through omp-only features: `aside` delivery, the `interruptible` wait, subagent handling and omp's plugin settings (table in §7.2). If it does, keep it: it uses those features, the shared library `@till-muellers/agent-message-bus-core` is extracted, and whether the package is renamed to `@till-muellers/agent-message-bus-omp` is decided then. If it does not, retire `@till-muellers/omp-agent-message-bus` instead of renaming it: omp users install the pi package, the omp code is deleted, and no library is made.
- **Message form.** A custom message keeps `details` for the ack. A pi memory extension (Hindsight) may not retain custom messages **[INFERENCE, unverified]**; a companion can retain from `agent-bus:entry` instead. Delivering as user messages would lose `details` and with them the ack key.
- **Blackboards for pi.** Left out of v1 (§1); adding them is a policy row and a ledger entry per tool.

### 8.1 Trial T1: the pi package in omp

Run on 2026-12-04 against omp 19.4.3 (the installed binary) and a local bus built from this branch, with a throwaway profile (`omp --profile amb-pi-trial --mode rpc --no-extensions -e extension/pi/index.ts`, removed afterwards) and `AGENT_BUS_URL`/`AGENT_BUS_TOKEN` set.

| Check | Result |
|---|---|
| Loading | omp loads `extension/pi/index.ts` and maps `@earendil-works/pi-coding-agent` and `typebox` to its own modules; `/agent-message-bus` is registered and answers. |
| `pi.getSettings()` | Absent: `session_start` fails with `pi.getSettings is not a function` (omp reports `extension_error`), the package stays inactive, `/agent-message-bus` says "not configured". omp keeps its settings in `config.yml` and plugin settings in its lockfile (§7.2), so the `settings.json` key has no counterpart in omp. |
| Tool registration | With a trial-only wrapper outside the package that handed the factory a `getSettings()` returning the key: the start passed (protocol, identity), all 11 tools registered without error, the inbox stream opened (`connected: true` on the bus). Whether omp honours `exposure` and `annotations` was not checked. |
| Steer while busy | Same wrapper, model `new-api/claude-haiku-5-5`: a direct message sent during a `bash` tool call entered the run after the tool result, at the next turn's start, before the next model call; no second run. |
| Wake while idle | Same wrapper: a direct message to the idle session started a run whose first message was the `agent-bus` custom message. |

Until Till decides, the omp package stays: without a settings source in omp the pi package stays inactive there, so omp sessions keep using the omp package.

Recommendation for the keep-or-retire decision: as it is, the pi package does not work in omp at all, since its only configuration source is missing there. Delivery itself works in omp (steer after the tool batch, idle wake), so the omp package's `aside` adds little over the pi package's `steer`; what keeps the omp package necessary today is configuration, then subagents, `/bus` with spawn, launchers and the local server. Retiring the omp package would need either an omp-side settings source for the pi package (a separate omp package, which is what exists) or `pi.getSettings()` in omp. Keeping it costs the shared library of §7.2 (X1).

