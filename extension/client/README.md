# Client library

Client of the [agent-message-bus server](../../server/README.md) for one agent in one space: the connection, the inbox with acknowledgement only after the agent has read an entry, the tools and the context block. It knows no harness. The bus's packages import it by relative path; a package installed from its own folder is bundled with it (`bun run bundle`).

## A harness with one session per agent

Import from `index.ts`, implement `BusHost` and create a session:

```ts
import { abortableSleep, consumeFallback, createBusSession, createClient, loadConfig } from "../client/index.ts";

const loaded = loadConfig(settings, consumeFallback(process.env), process.env); // reads and removes AGENT_BUS_URL, AGENT_BUS_TOKEN
if (loaded.kind === "valid") {
	const session = createBusSession({ config: loaded.config, client: createClient(), fetchFn: fetch, sleep: abortableSleep, state, now: Date.now, host });
}
```

`createBusSession` returns at once and connects in the background, in this order: protocol and identity check, `host.offerTools`, inbox stream, `host.connection("connected")`. The host's side of the contract is in [`session/host.ts`](session/host.ts), the session's in [`session/runtime.ts`](session/runtime.ts). What the harness decides:

- **Waking and steering.** `handOver` receives the message, its delivery class and the phase the session was in. `interrupt` and `queue` should reach a busy session before its next model call and start a run in an idle one; `deferred` waits for the next run.
- **Acknowledging.** Call `session.consume(ids)` when a model request carries the entries, with the ids from `message.details.entryIds`. The server replays what was not consumed to the next session.
- **One entry per message.** Posts to one blackboard thread that arrive while the session is busy come as one message. A harness that needs one message per entry builds them with `noticeMessage([entry], envelopeOptions(config))` for each of `message.details.entries`.
- **Process state.** `state` holds when the process first opened its stream. Keep the object where a reload of the plugin does not reach, such as a slot on `globalThis`.
- **Context block.** Put `session.block()` in front of every model request. `turnLines` words `contextLines` for a harness in which bus entries start runs.

[`extension/pi/`](../pi/) is the example.

`index.ts` and `session/` import `typebox`, which the harness supplies or the bundle contains.

## Other clients

A client that builds its session from the parts imports the modules it needs, as the omp plugin (`extension/lib/`) and the MCP server (`extension/mcp/`) do. The omp plugin is installed without `typebox` and therefore imports neither `index.ts` nor `session/`. The folders and what each may import: `tests/layout.test.ts`.
