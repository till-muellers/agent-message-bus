# agent-message-bus for pi

A [pi](https://pi.dev) package that connects a pi agent to an [agent-message-bus](https://github.com/till-muellers/agent-message-bus/blob/develop/server/README.md) server, natively rather than through MCP:

- the messaging tools of one space under their bus names, with the space filled in for every call;
- the agent's inbox delivered into the running session: steered between steps while it works, a new run while it is idle;
- each entry acknowledged only after a model request carried it, so nothing is lost when the process ends;
- a context block in front of every model request: who the agent is on the bus and the server's agent guide (with `exposure: deferred` only who the agent is, naming no tool);
- `pi.events` channels for companion extensions.

It speaks the bus's own terms and knows nothing about any team built on it. The design is [`docs/design/specs/pi-adapter/analysis.md`](https://github.com/till-muellers/agent-message-bus/blob/develop/docs/design/specs/pi-adapter/analysis.md), the behaviour its `pi-*.feature` files.

## Install

Every release of this package has a tag `pi-v<version>` (this one: `pi-v0.8.0`) whose tree is this folder alone, so pi finds the package at the root of the clone (pi installs a git source as a whole repository). Install it into the agent directory that should have the bus, for an Orca bot the bot's own:

```sh
pi --agent-dir <bot>/.pi/agent install git:github.com/till-muellers/agent-message-bus@pi-v0.8.0
pi install git:github.com/till-muellers/agent-message-bus@pi-v0.8.0      # every pi session of the user
pi --agent-dir <bot>/.pi/agent list
```

The tag is pinned and never moves: to update, install the new tag with the same command, which replaces the entry. `pi remove git:github.com/till-muellers/agent-message-bus` removes it. The package has no runtime dependencies (pi supplies its SDK and `typebox`), so pi's `npm install` in the clone fetches nothing.

While developing, load a checkout by path instead; this is for the machine that holds the checkout, never for deploying:

```sh
pi -e <checkout>/extension/pi/index.ts                       # the sources
pi --agent-dir <throwaway> install <checkout>/extension/pi   # the bundle, after `bun run bundle`
```

## Settings

The key `agent-message-bus` in pi's `settings.json`, like any pi extension's settings: `<agent-dir>/settings.json` (`~/.pi/agent` unless `--agent-dir` or `PI_CODING_AGENT_DIR` moves it) and, in a trusted project, `.pi/settings.json`, which pi merges over the user file key by key (arrays are replaced). Several agents on one machine each get their own identity from their own agent directory.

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

| Key | Default | Meaning |
|---|---|---|
| `serverUrl` | `AGENT_BUS_URL` | Base URL of the bus server. Required. |
| `space` | | The one space this agent works in; every tool acts there. Required. |
| `name` | | The agent's name on the bus; the token must belong to it. Required. |
| `token` | `AGENT_BUS_TOKEN` | The agent's bus token: `${NAME}` or `$NAME` takes it from the environment (also inside text; `$$` is a literal `$`). A literal belongs only in the user file, never in a project file. `!command` is refused. Required. |
| `tools` | all | The tools to register, e.g. `["bus_send_direct", "bus_wait"]`. |
| `exposure` | `direct` | `direct`: declared to the model. `deferred`: callable by other extensions' tools (`ctx.executeTool`) and `tool_search`, not declared. For an extension that wraps the bus tools in its own: the context block then names no bus tool and carries no guide. |
| `guide` | `server` | `off` leaves the server's guide out of the context block. With `exposure: deferred` it is always left out, since it is written around the bus tools. |
| `replyHints` | `true` | `false` ends each entry's envelope after the body. |
| `staleTopicMessages` | `deliver` | `ack-unseen` acknowledges topic messages from before this process first connected without showing them. |

Order for the url and the token: the settings, then the environment variable. `AGENT_BUS_URL` and `AGENT_BUS_TOKEN` are read once when pi loads the package and removed from the environment, so commands the agent runs do not see them.

Without the key and without the variables the package stays silent. In a run without tools (`pi --no-tools`, such as Orca's nightly tidy-up of a bot) it stays off the bus without a notice: no request, no stream, so the agent's session that can answer keeps the inbox; `/agent-message-bus` says so. A key with problems is reported once per problem (`agent-message-bus.<key>: …`, never a value) and the package stays inactive, as it does when the server rejects the token, when `bus_whoami` names another agent or another space, or when the server is too old. A server that does not answer is retried (1 s doubling to 30 s).

### `/agent-message-bus`

pi does not watch `settings.json`, and in RPC mode (pi under Orca) `/reload` reaches the model instead of pi. The package's own command covers both:

| Command | Effect |
|---|---|
| `/agent-message-bus` | The effective settings and the connection state; the token only as `<set>`. |
| `/agent-message-bus set <key> <value> [--project]` | Writes one value of the `agent-message-bus` key (JSON, else text), validated first, every other key kept; then reloads. `--project` writes `.pi/settings.json`, only in a trusted project. |
| `/agent-message-bus reload` | Reloads after a hand edit. |

A value given to `set` is recorded in the session, so set the token as a reference: `/agent-message-bus set token ${WORKER_1_BUS_TOKEN}`.

## Tools

`bus_send_direct`, `bus_list_topics`, `bus_create_topic`, `bus_subscribe_topic`, `bus_unsubscribe_topic`, `bus_send_topic`, `bus_list_topic_subscribers`, `bus_close_topic`, `bus_list_participants`, `bus_space_overview` and `bus_wait`, as far as the server serves them. Descriptions and schemas are the server's ([`server/TOOLS.md`](https://github.com/till-muellers/agent-message-bus/blob/develop/server/TOOLS.md)), without `space`, and without `critical` for a member. Each tool carries MCP annotations (`readOnlyHint`, …) for permission extensions.

`bus_wait` is local: it returns a matching entry as soon as the stream brings it, or `[]` after `timeoutSeconds`; any other entry that arrives meanwhile ends it early with `[]` and follows right after the tool result. Without the stream (another session holds it) it asks the server.

## Delivery

Each entry is a custom message (`customType: "agent-bus"`) whose content is an `<agent-bus-entry>` envelope with the real sender, the space and the channel. Direct and topic messages are sent with `deliverAs: "steer", triggerTurn: true`: a busy session gets them after its running tool calls, an idle one starts a run. Lifecycle notices (a topic closed) wait for the next run. Print and JSON mode never start a run from the bus.

The server keeps one inbox stream per agent. A second session of the same agent gets a notice, keeps working tools and takes over the stream when the first one ends. Ending a session closes the stream and touches nothing else: subscriptions stay, unacknowledged entries replay at the next start.

## Companion extensions

| Channel | |
|---|---|
| `agent-bus:entry` | published: `{entry, deliverAs}` for every entry handed to the session |
| `agent-bus:connection` | published: `{state: "connected" \| "conflict" \| "retrying" \| "logged-out", agent, space}` |
| `agent-bus:instance` | a second loaded copy stays off |
| `agent-bus:call` | emit `{tool, args, resolve, reject}`: runs one of the tools above as this agent in its space, also outside tool calls (for example in `session_shutdown`); rejects with `unavailable` while the package is inactive |

No payload carries the token.

## Development

pi installs this folder without the rest of the repository, so its manifest points at the committed bundle `dist/index.js`, which holds this package (`index.ts`, `adapter/`) and the client library [`extension/client/`](https://github.com/till-muellers/agent-message-bus/tree/develop/extension/client) it is built on. After a change to either, run `bun run bundle` in the repository root and commit the result; `tests/bundle.test.ts` fails while it is stale. `tests/pi/parity.test.ts` compares what the bundle registers in pi with the released version its baselines name.

The package has a pi manifest only, no runtime dependencies, and the pi SDK and `typebox` as `"*"` peer and pinned dev dependencies. A change goes into [`CHANGELOG.md`](CHANGELOG.md) with the version it is released as; the release steps are in the root [README](https://github.com/till-muellers/agent-message-bus/blob/develop/README.md#releasing). Tests are under [`tests/pi/`](https://github.com/till-muellers/agent-message-bus/tree/develop/tests/pi) (`bun test tests/pi`); the repository's checks are in [`.omp/AGENTS.md`](https://github.com/till-muellers/agent-message-bus/blob/develop/.omp/AGENTS.md).
