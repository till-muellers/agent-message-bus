# pi adapter: the bus as a native pi extension

Bead `agent-message-bus-apn`. Status: specified, not built.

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
| `pi-config.feature` | config files and their layering, token value syntax and fallback, identity check, inactive states |
| `pi-tools.feature` | tool set, fixed space, schemas, local `bus_wait`, approval hints |
| `pi-delivery.feature` | tools before stream, steer and wake, ack on consumption, one stream per agent, session end, stale topic messages |
| `pi-companions.feature` | `pi.events` channels for other extensions of the session, the call channel |

---

## 1. Scope

| In | Out |
|---|---|
| One bus identity per pi agent directory (or trusted project), read from config files like any pi extension's | `/bus` command, invites (`/bus accept`, `--bus-accept`), `/bus promote`, login/logout at runtime |
| The messaging tools of one space: direct messages, topics, participants and presence, overview, `bus_wait` | Blackboards, space and membership management, admin and leader tools, `bus_spawn_worker` and the terminal launchers, a local server |
| Push delivery of the inbox into the session, ack after consumption | Subagents (pi has none built in) |
| A context block with identity and the server guide | TUI cards and renderers (Orca's pi host ignores them, `pi-docs:extensions.md` "Mode Behavior"); the status line |
| `pi.events` publishing and a call channel for companion extensions | Any team vocabulary, rooms, location rules, visit games, Orca mail |
| | Keeping a stopped pi process alive or restarting it: that is the harness platform's job (Orca's idle stop, a nudge service) |

Blackboards and management are left out because no pi consumer needs them yet, not because they cannot work: each is one row in the tool policy (§3.1) and needs nothing new in delivery, since thread posts and lifecycle notices already arrive through the inbox.

## 2. Configuration

The extension is configured exactly like any pi extension: JSON files in pi's own configuration locations, layered the way pi layers its configuration, with secrets in pi's own value syntax. It adds no credential store, no file of its own outside these locations and no setting of its own in pi's `settings.json`.

### 2.1 Config files and layering

pi 1.7.0 has two configuration scopes (`pi-docs:configuration.md`): the agent directory (user level, `~/.pi/agent` unless `--agent-dir` or `PI_CODING_AGENT_DIR` moves it) and `.pi` under the working directory (project level, honoured only after project trust is granted). Project settings override agent-directory settings (`pi-docs:settings.md`). For an extension's own configuration pi's docs show one convention: a JSON file named after the extension, `<agent-dir>/<name>.json` and `<cwd>/.pi/<name>.json`, project overriding global, the project file read only when `ctx.isProjectTrusted()` (`pi-docs:extensions.md` `ctx.cwd` and `ctx.isProjectTrusted()`, which builds the path from `CONFIG_DIR_NAME`; the `preset` example extension, `examples/extensions/preset.ts:66-99`, loads `getAgentDir()/presets.json` and `<cwd>/.pi/presets.json` and lets the project win). This extension uses exactly that:

| Precedence | Source | Read when |
|---|---|---|
| 1 (highest) | `<cwd>/<CONFIG_DIR_NAME>/agent-message-bus.json` (`.pi/agent-message-bus.json`) | the project is trusted (`ctx.isProjectTrusted()`) |
| 2 | `<agent-dir>/agent-message-bus.json`, `<agent-dir>` = `getAgentDir()` | always |
| 3 (lowest) | environment fallback `AGENT_BUS_URL` for `serverUrl`, `AGENT_BUS_TOKEN` for `token` (§2.2) | the key is set in neither file |

- Keys merge one by one: a key in the project file replaces the same key of the agent-directory file; the rest of the agent-directory file stays. Arrays (`tools`) are replaced, not combined.
- Both files are read at every `session_start`, so `/reload` picks up a changed file as it does for pi's own settings (`pi-docs:configuration.md`). `getAgentDir()` is read there, never at load: `--agent-dir` sets `PI_CODING_AGENT_DIR` only after modules load (`pi-dist:config.js:505-523`).
- Identity therefore follows the agent directory, which only that agent loads, unless a trusted project names another one. Several agents on one machine share one copy of the extension; each has its own agent directory.

| Key | Required | Meaning | Example |
|---|---|---|---|
| `serverUrl` | yes (or `AGENT_BUS_URL`) | Base URL of the bus server | `https://bus.example.org` |
| `space` | yes | The one space this agent works in; every tool acts there | `demo` |
| `name` | yes | The agent's name on the bus; must equal `bus_whoami.name` | `worker-1` |
| `token` | yes (or `AGENT_BUS_TOKEN`) | The agent's bus token in pi's config value syntax (§2.2) | `${WORKER_1_BUS_TOKEN}` |
| `tools` | no | The subset of §3 to register, by bus name; default all of §3 | `["bus_send_direct", "bus_wait"]` |
| `exposure` | no | pi tool exposure of the registered tools: `direct` (declared to the model) or `deferred` (callable by other tools, found by `tool_search`, not declared); default `direct` | `deferred` |
| `guide` | no | `server`: the context block carries the server guide; `off`: identity only; default `server` | `off` |
| `replyHints` | no | Whether an entry's envelope ends with the bus tool call that answers it; default `true` | `false` |
| `staleTopicMessages` | no | `deliver` or `ack-unseen` (§4.6); default `deliver` | `ack-unseen` |

Unknown keys are an error, so a typo does not silently fall back to a default.

| State | Effect |
|---|---|
| Neither file exists and no fallback variable is set | The extension stays inactive: no tools, no stream, no notice. One shared install can serve agent directories with and without a bus identity. |
| A file unreadable or invalid JSON; after merging, a missing or unknown key or a bad value | Inactive; one notice naming the file (or the merged configuration) and the key, never a value. |
| The token does not resolve (§2.2) | Inactive; one notice naming the missing environment variable or saying the command failed, never the token or the command's output. |
| Server unreachable at start | Tools stay inactive; the start is retried with the inbox backoff (1 s doubling to 30 s) until it succeeds or the session ends. |
| Server protocol below the core's `MIN_SERVER_PROTOCOL` (2 today, `amb:extension/lib/version/server-protocol.ts`) | Inactive; the core's "too old" notice. |
| `bus_whoami` fails with `unauthenticated` | Inactive; notice "token rejected". |
| `bus_whoami.name` differs from `name`, or `space` is not among `bus_whoami.spaces` | Inactive; notice naming both names or the space. A token copied to the wrong agent never acts under another name. |

### 2.2 The token

`token` is an ordinary config value with the syntax pi uses for secrets in its own files, `apiKey` and headers in `models.json` and `env`/`headers` in `mcp.json` (`pi-docs:models.md` "Configure a compatible endpoint", `pi-docs:models-configuration.md`, `pi-docs:mcp.md`):

| Form | Resolves to |
|---|---|
| a literal | itself |
| `$NAME` or `${NAME}`, also inside a longer string | the environment variable `NAME`; `$$` is a literal `$`, `$!` a literal `!` |
| `!command` (the whole value) | the trimmed stdout of the command, run once per process and cached, as pi does |

pi resolves these with `resolveConfigValue` (`pi-dist:core/resolve-config-value.js`), which 1.7.0 does not export from its package entry; the adapter reproduces the same rules, and its tests pin the cases above against pi's documented behaviour.

When neither file sets `token`, the extension falls back to `AGENT_BUS_TOKEN` (and `serverUrl` to `AGENT_BUS_URL`), the variables the omp extension already reads (`amb:extension/lib/session/env.ts`). This is the order pi itself uses for provider keys: a key in a config file before the provider's environment variable (`pi-docs:models.md` "When several credential sources are configured"). Like the omp extension, it reads the two fallback variables once at load and removes them from `process.env`, so commands the agent runs do not inherit them; a file value that names `${AGENT_BUS_TOKEN}` resolves against the captured value.

A literal token is plain text in a config file. That is acceptable only in a file that never goes to git: the agent-directory file normally lives outside any repository; a project `.pi/agent-message-bus.json` with a literal token must be git-ignored, or use `${NAME}` instead.

The resolved token is kept in memory only and never written to the session, the context block, a notice, a log line or a `pi.events` payload.

### 2.3 Deployment

The pi adapter is its own package, `@till-muellers/agent-message-bus-pi`, with a pi manifest only (one package serves exactly one harness, §7.2):

```json
"keywords": ["pi-package"],
"pi": { "extensions": ["./index.ts"] }
```

An agent loads it like any pi extension: `pi install npm:@till-muellers/agent-message-bus-pi` (user scope, or `--local` for the project), or a local path in `settings.json` `extensions`. The package has no runtime dependencies of its own; the pi SDK is a `"*"` peer dependency that pi provides (`pi-docs:packages.md` "Declare dependencies"). Several agents on one machine can share one installed copy; each reads its own config files.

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
- Results: send receipts are rendered as text (`to: live|queued`, core `render/send-receipt.ts`); other results stay compact JSON; errors read `<code>: <message>` (`amb:server/TOOLS.md` "Errors").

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
3. Without an open stream (another session holds it, §4.4): the call is forwarded to the server's `bus_wait`, and what it returns is claimed in the ledger, exactly as the omp tool does.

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
| Identity, server, space, token | config files in pi's layering (§2) | the deployed values (server URL, space, names, tokens) in each agent's config file |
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

A package is built for one harness. If another harness loads it as it is, that is welcome: it stays a package of its own harness, is used in the other one unchanged, and no separate package is made for the other harness (Till, 2026-12-04).

**Target: one package, `@till-muellers/agent-message-bus-pi`** in `extension/pi/`, with a pi manifest only, the pi SDK as a `"*"` peer dependency and as a devDependency for types and tests (§8). It holds the pi adapter and the host-neutral modules of §7.1, moved there from the omp extension:

| Folder | Holds |
|---|---|
| `extension/pi/lib/` (host-neutral) | `bus/` (client, SSE, entry, errors, health), `delivery/` (loop, runner, ledger, waiters, acker, consumption, post notices, routing, sender reach, bus events, conflict), `context/`, `render/` text parts (envelope, escape, entry label, details, send receipt, ISO time), `process/runner.ts`, `version/server-protocol.ts`; no import of any harness SDK |
| `extension/pi/` (adapter) | `index.ts` wiring, config loading and token resolution (§2), tool registration, the pi mechanism table, the `context` and `session_*` handlers, the call channel |

**omp can load the pi package as it is.** omp 18.12.6 reads a package's `omp` manifest and falls back to its `pi` manifest (`omp:src/extensibility/plugins/installer.ts:70`, `plugins/manager.ts:629`, `extensions/directory-resolution.ts:69`), and resolves imports of `@earendil-works/pi-coding-agent` to its own API through a compatibility shim that also exports `getAgentDir` and `CONFIG_DIR_NAME` (`omp:src/extensibility/legacy-pi-coding-agent-shim.ts`; `omp:` = `@oh-my-pi/pi-coding-agent` 18.12.6 in this repository's `node_modules`). **[INFERENCE]** In omp the config files then come from omp's agent directory and project folder, and the config rules of §2 apply there unchanged.

**What the pi package does not give omp**, and the existing omp package (`@till-muellers/omp-agent-message-bus`) does:

| omp-only behaviour | pi package in omp |
|---|---|
| Delivery as `aside`: at the next step boundary without interrupting the running tool batch (`omp-parity/omp-delivery.feature`) | `steer`, which omp treats as a parent-style steer **[INFERENCE: how omp maps an extension `steer` while busy is to be tested]** |
| `interruptible` `bus_wait` (omp aborts the wait when an aside or steer is queued) | the ledger ends the wait itself (§3.4), which works in omp too |
| Tool presentation: `loadMode` essential/discoverable and `approval` tiers (`amb:extension/lib/tools/tool-policy.ts`) | pi `exposure` and `annotations`; omp's defaults for extension tools are `discoverable` and approval `exec` (`omp-parity/analysis.md` §2.4) |
| Subagents: blackboard allow-list, the main session's identity, attribution line, no stream (`omp-parity/omp-subagents.feature`) | none: each subagent loads its own instance with the full tool set and the same identity; its stream is refused with 409 |
| `/bus` command (login, accept, promote, spawn, server), `--bus-url`/`--bus-accept`, worker spawn with terminal launchers, local server | none |
| TUI cards and the status line | none |
| Blackboard tools | none in v1 (§1) |

**Until Till decides (§8),** the omp package stays as it is at the repository root (`files: ["extension"]`) and imports the moved host-neutral modules from `extension/pi/lib/` by relative path, so the code exists once and no library package is made yet. The seams of §7.3 keep omp's behaviour unchanged.

**Only if the omp package stays** is a shared core library justified. Then the host-neutral modules move out of the pi package into `@till-muellers/agent-message-bus-core` (`extension/core/`), and both packages depend on it:

- a real dependency, not bundled: listed in `dependencies`, imported by package name, pinned to the exact version;
- published as JavaScript compiled by `tsc` with declarations, so any host loads it without transpiling a dependency (**[INFERENCE]** whether pi's loader would transpile TypeScript inside `node_modules` is unverified);
- no harness SDK in any form, not runtime, peer or dev;
- versions in lockstep with both harness packages, the root `package.json` the single source (`scripts/release_version.py`), a fitness test keeping them equal;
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
| R1 | Distribution of the pi package (registry or repository root, §8); install section of its README. | S | C1 |
| PI1 | pi adapter: config files and layering, token resolution and fallback, start sequence, identity check, tool registration with schema edits and annotations. No stream yet. | M | C2 |
| PI2 | Inbox: stream after tools, pi mechanism table, custom message, ack via `context`, context block, 409 and 401 handling, `session_shutdown`. | M | PI1 |
| PI3 | Local `bus_wait` with `endWaitOnHandOver` and the forwarded path. | S | PI2 |
| PI4 | `pi.events` channels, two-copy handshake, `agent-bus:call`, `staleTopicMessages`. | S | PI2 |
| PI5 | Docs and wording: `extension/pi/README.md`, root README, the guide's "Mail" section and `bus_wait`'s server description name pi next to omp (then regenerate `server/TOOLS.md`); live smoke in pi `rpc` under Orca. | S | PI3, PI4, R1 |
| T1 | Trial of the pi package in omp against the table of §7.2; result and recommendation for Till's decision (§8). | S | PI5 |
| X1 | Either retire the omp package (delete its code and tests, point omp users to the pi package) or extract `@till-muellers/agent-message-bus-core` from the pi package with both packages depending on it, per Till's decision. | M | T1 |

Live smoke (PI5): wake an idle agent by a direct message; steer a busy one; ack only after a model request carried the entry (kill the process before, see it replay); second session gets the conflict notice and keeps working tools; `ack-unseen` drops a topic message sent while the process was down; what Orca's chat shows for an extension-started run (research: only the assistant's answer and tool calls).

## 8. Open decisions

- **Type dependency.** At runtime the pi adapter imports `getAgentDir` and `CONFIG_DIR_NAME` from `@earendil-works/pi-coding-agent`, which pi provides and which the package lists only as a `"*"` peer dependency (§7.2). For its types and the fake API in tests it wants the package as a devDependency. The repository asks before any new dependency (`.omp/RULES.md`); the alternative is local structural types, as `bus-events.ts` does for omp's event bus.
- **Retire or keep the omp package (after T1).** Once the pi package exists, test it in omp against the table of §7.2. If it serves omp well enough, retire `@till-muellers/omp-agent-message-bus` instead of renaming it: omp users install the pi package, the omp code is deleted, and no core library is made. Otherwise keep the omp package (whether it is then renamed to `@till-muellers/agent-message-bus-omp` is decided at that point); only then is the shared library `@till-muellers/agent-message-bus-core` justified (§7.2).
- **Distribution of the pi package.** While the repository root is the omp package, a git install of the repository does not reach `extension/pi/`, so the pi package needs a registry: public npm under the `@till-muellers` scope (installs need no credentials) or GitHub Packages (every installing machine needs a token with `read:packages`). If the omp package is retired, the pi package can become the repository root instead, and both `pi install git:github.com/till-muellers/agent-message-bus` and `omp plugin install github:till-muellers/agent-message-bus` install it from git without a registry. Until then, agents install it from a checkout by local path.
- **Message form.** A custom message keeps `details` for the ack. A pi memory extension (Hindsight) may not retain custom messages **[INFERENCE, unverified]**; a companion can retain from `agent-bus:entry` instead. Delivering as user messages would lose `details` and with them the ack key.
- **Blackboards for pi.** Left out of v1 (§1); adding them is a policy row and a ledger entry per tool.
