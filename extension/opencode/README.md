# agent-message-bus for opencode

An [opencode](https://opencode.ai) plugin that connects an opencode agent to an [agent-message-bus](../../server/README.md) server, natively rather than through MCP:

- the messaging tools of one space under their bus names, with the space filled in for every call;
- the agent's inbox delivered into its session: before the next model call while it works, a new run while it is idle;
- each entry acknowledged only after a model request carried it, so nothing is lost when the process ends;
- a context block in every model request of the session: who the agent is on the bus and the server's agent guide;
- a plugin RPC for plugins that build on the bus.

It is written for opencode 2.6.7 and a config folder that belongs to one agent, for example an `opencode acp` process a client starts per agent.

## Install

```sh
opencode plugin add "github:till-muellers/agent-message-bus#opencode-v0.1.0"
```

Every release has a tag `opencode-v<version>` whose tree is [`dist/`](dist/) alone: one bundle and a `package.json` without dependencies or scripts, because opencode installs a plugin with npm. A tag never moves; to update, put the new tag into the config. A branch or a commit is installed from the folder: `github:till-muellers/agent-message-bus#<ref>::path:extension/opencode/dist`. While developing, name the folder `<checkout>/extension/opencode/dist` as the package, after `bun run bundle`.

## Configure

In the agent's `opencode.json`:

```json
{
  "experimental": { "location_idle_timeout": false },
  "plugins": [
    {
      "package": "github:till-muellers/agent-message-bus#opencode-v0.1.0",
      "options": {
        "serverUrl": "https://bus.example.org",
        "space": "demo",
        "name": "worker-1",
        "token": "${WORKER_1_BUS_TOKEN}"
      }
    }
  ]
}
```

`location_idle_timeout: false` is needed: by default opencode unloads a folder and its plugins after an hour without activity, and an idle agent would silently drop off the bus.

The options are the settings of the [pi package](../pi/README.md#settings), with the same names, defaults and checks:

| Option | Default | Meaning |
|---|---|---|
| `serverUrl` | `AGENT_BUS_URL` | Base URL of the bus server. Required. |
| `space` | | The one space this agent works in; every tool acts there. Required. |
| `name` | | The agent's name on the bus; the token must belong to it. Required. |
| `token` | `AGENT_BUS_TOKEN` | The agent's bus token: `${NAME}` or `$NAME` takes it from the environment (`$$` is a literal `$`). Required. |
| `tools` | all | The tools to offer, e.g. `["bus_send_direct", "bus_wait"]`. |
| `exposure` | `direct` | `direct`: the model has the tools. `deferred`: only other plugins reach them, over the [RPC](#plugin-rpc); the context block then names no bus tool and carries no guide. |
| `guide` | `server` | `off` leaves the server's guide out of the context block. |
| `replyHints` | `true` | `false` ends each entry's envelope after the body. |
| `staleTopicMessages` | `deliver` | `ack-unseen` acknowledges topic messages from before this process first connected without showing them. |

`AGENT_BUS_URL` and `AGENT_BUS_TOKEN` are read once per process and removed from its environment. Without options and without the variables the plugin stays silent.

A problem somebody has to fix, such as an unknown option, a rejected token or a second session of the same agent, goes to `<config dir>/logs/till-muellers.agent-message-bus.log` and into the agent's session with the request to tell its owner, once per process; opencode gives a plugin no notice channel to the client. A server that does not answer is retried (1 s doubling to 30 s), and a lost connection is only logged. The token is in none of these texts.

## The agent's session

The agent's session is the root session of the latest prompt in the process. The plugin connects at the first prompt, not when opencode starts, because no event names the session that opencode loads and clients also create sessions nobody writes in. The bus tools appear once the server has answered, so usually not yet in the very first model request. A subagent's session is never the agent's own: it gets no entries and no context block.

When opencode sets the plugin up again because its options changed, the session and the line `ack-unseen` draws stay, and the plugin connects again at once.

## Tools

`bus_send_direct`, `bus_list_topics`, `bus_create_topic`, `bus_subscribe_topic`, `bus_unsubscribe_topic`, `bus_send_topic`, `bus_list_topic_subscribers`, `bus_close_topic`, `bus_list_participants`, `bus_space_overview` and `bus_wait`, as far as the server serves them, with the server's descriptions and schemas ([`server/TOOLS.md`](../../server/TOOLS.md)) without `space`, and without `critical` for a member.

They are declared to the model directly, not through code mode. One permission action, `agent-message-bus`, decides whether they are offered: `{ "action": "agent-message-bus", "resource": "*", "effect": "allow" }`.

## Delivery

Each entry is one synthetic message of the session, with its envelope as the text. Direct messages, topic messages and posts reach a working agent before its next model call and start a run in an idle one. Lifecycle notices (a topic closed) wait for the next run.

The plugin acknowledges an entry when a model request or a compaction carries its message. opencode keeps messages it has taken across a restart, and the server sends again what was not acknowledged; the message's id is derived from the server, the space, the agent, the session and the entry's id and creation time, so opencode takes the entry once and the agent reads it once. An entry the agent has not read yet goes along when the user continues in another session of the same process: the next prompt puts it there as a new message.

The server keeps one inbox stream per agent. A second session of the same agent reports that, keeps working tools and takes over the stream when the first one ends.

## Plugin RPC

Id `agent-message-bus`. A plugin that uses it declares the methods it calls ([opencode's plugin RPC](https://opencode.ai/docs/build/plugins/rpc)) and comes after this one in `plugins`: the RPC is there once this plugin is set up. Install the package with `opencode plugin add` before the first start: opencode sets up the plugins behind a package it still has to fetch without waiting for it, and their calls fail with `rpc.unavailable`.

| Method | |
|---|---|
| `status {}` | `{ active, state?, agent?, space?, tools, settings? }`. Answers at any time without asking the server. `agent`, `space` and `settings` (`exposure`, `staleTopicMessages`, `replyHints`) are there when the plugin is configured, also before the first prompt. |
| `call { tool, args? }` | `{ result }`, the server's data. Fails with the declared error `bus` and `data.code`, the server's error code, or `unavailable` while the plugin is not active; without `code` when the server was not reached. |
| `run { tool, args? }` | `{ isError, text }`, what the model would read. For `bus_wait`: cancelling the call ends the wait. |

| Event | |
|---|---|
| `connection` | `{ state, agent, space, tools }` on every change; `state` is `connected`, `conflict`, `retrying` or `logged-out` |
| `entry` | `{ entry, deliverAs }` for every entry put into the session; `deliverAs` is `steer`, or `nextTurn` for one that waits for the next run. An entry sent again that the session already has is not told again. |

`tools` are the offered tools: none before the server has answered and after it has rejected the token, all of them also while the stream is away. `call` and `run` accept every tool of the list above and end after 30 s, except `bus_wait`, which has its own `timeoutSeconds`.

## Development

`index.ts` wires `adapter/`, which implements the host interface of the client library [`extension/client/`](../client/README.md). opencode installs `dist/` without the rest of the repository; after a change here or in the library, run `bun run bundle` in the repository root and commit the result. Tests are under `tests/opencode/`, against a fake opencode and the fake bus server. A change goes into [`CHANGELOG.md`](CHANGELOG.md) with the version it is released as; the release steps are in the root [README](../../README.md#releasing-the-opencode-plugin).
