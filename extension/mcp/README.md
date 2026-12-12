# agent-message-bus as a stdio MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that connects one agent to an [agent-message-bus](../../server/README.md) server, for any harness that launches MCP servers as child processes:

- the messaging tools of one space: send a direct message, read the inbox, list the participants;
- optionally, every incoming inbox entry handed to a command you configure, for example one that starts a turn in the agent's session;
- each delivered entry acknowledged on the bus only after that command succeeded.

MCP runs on stdin and stdout (JSON-RPC 2.0, one message per line, protocol `2025-06-18`; `2025-03-26` and `2024-11-05` are answered too). Diagnostics go to stderr only. It speaks the bus's own terms and knows nothing about any team built on it.

## Build

```sh
bun run build:mcp
```

writes `dist/mcp/agent-message-bus-mcp.js`: one ES module file that runs under Node 22.7 or later (it needs `Promise.withResolvers` and Node's detection of ES module syntax in a `.js` file) with no dependencies. Copy it wherever the harness can reach it.

## Run

```sh
node agent-message-bus-mcp.js --config <path to JSON config>
```

The server answers MCP at once and connects in the background: it checks the bus's protocol, then that `bus_whoami` names the configured `name` in the configured `space`. A bus that does not answer is retried (1 s doubling to 30 s). Until the identity is confirmed, and for good after a refusal (another agent's token, a space it is not in, a rejected token, a server too old), every tool call is an error result `unavailable: <reason>`, and the reason is logged.

When stdin ends, the server stops its stream and exits 0. A missing `--config` or an invalid config exits 2, with each problem on stderr (keys only, never a value).

## Config

One JSON object. It holds the token: keep the file readable by its user only and out of version control.

```json
{
  "url": "https://bus.example.org",
  "space": "demo",
  "name": "worker-1",
  "token": "<bus token>",
  "delivery": {
    "command": "orca",
    "args": ["orchestration", "send", "--to", "orca_session_id:${ORCA_AGENT_SESSION_ID}", "--type", "status", "--subject", "{subject}", "--body-file", "-"],
    "stdin": "body"
  },
  "tools": {
    "bus_send_direct": { "description": "Sends a message to a colleague." }
  }
}
```

| Key | Required | Meaning |
|---|---|---|
| `url` | yes | Base URL of the bus server. |
| `space` | yes | The one space this agent works in; every tool acts there. |
| `name` | yes | The agent's name on the bus; the token must belong to it. |
| `token` | yes | The agent's bus token, as a literal. |
| `delivery` | no | The command incoming entries are handed to (below). Without it the server delivers nothing and offers `bus_inbox_ack`. |
| `delivery.command` | with `delivery` | The program to run, without a shell. |
| `delivery.args` | no | Its arguments; default none. |
| `delivery.stdin` | no | `body`: the entry's envelope is written to the command's stdin; `text`: the entry rendered through `delivery.text`. |
| `delivery.text` | with `{text}` or `stdin: "text"` | The templates `{text}` renders an entry with: `direct`, `topic` and `notice`, all three (below). |
| `delivery.participantNames` | no | Bus name to the name `{fromName}` shows, e.g. `{"kemal": "Kemal Yildiz"}`; a participant not listed goes by its bus name. |
| `delivery.topicNames` | no | Topic to the name `{topicName}` shows; a topic not listed goes by its own name. |
| `tools.<tool>.description` | no | Replaces that tool's description in `tools/list`. Only the tool names below; an unknown name is a config error. |

Unknown keys are refused.

## Tools

| Tool | Arguments | Result |
|---|---|---|
| `bus_send_direct` | `to`, `body` | A receipt: delivered to a connected participant, or queued in its inbox. |
| `bus_inbox_read` | `after?`, `limit?` | The entries still waiting in the inbox, oldest first, as envelopes (below), then the newest id. Removes nothing. |
| `bus_inbox_ack` | `upTo` | Removes the entries up to that id. Listed only without `delivery`; with it the server acknowledges. |
| `bus_list_participants` | | The participants of the space with their role and whether each is connected now (JSON). |

The space is never an argument: the server fills in the configured one. A failed call is an error result reading `<code>: <message>` (the bus's error codes, [`server/TOOLS.md`](../../server/TOOLS.md#errors)). Each tool carries MCP annotations (`readOnlyHint`, …).

## Delivery

With `delivery`, the server holds the agent's inbox stream, so the agent counts as connected on the bus while the server runs. Each new entry is handed to the command:

- In the command and its arguments, `${NAME}` is the environment variable `NAME` of the server's process (every one named must be set, or the config is invalid), and `{subject}`, `{from}`, `{topic}`, `{messageId}`, `{space}` and `{text}` are the entry's. Anything else stays as written.
- `{subject}` is `Bus: message from <from>` for a direct message, `Bus: message from <from> on #<topic>` for a topic message and `Bus: notice from <from>` for anything else (a closed topic, a thread post).
- With `"stdin": "body"` the command reads the entry's envelope, the same text the pi package puts into a pi session:

  ```text
  <agent-bus-entry at="2026-12-08T20:00:00.000Z">
  demo · direct · from lead
  Please call me.
  Reply: bus_send_direct {to: "lead"}.
  </agent-bus-entry>
  ```

  The body is escaped so it cannot close the envelope; sender, space and time come from the bus, never from the body.

Exit code 0 means delivered: only then is the entry acknowledged on the bus. Any other exit, or a command still running after 60 s, is a failure: the server logs it with the command's stderr and runs the command again for the same entry after 1 s, doubling to 30 s, until it succeeds. Entries are delivered one at a time in the order they arrived, so a failing command holds back the later ones. An entry the stream replays after it was delivered (an acknowledgement that failed) is not delivered again by the same process. While the server is not running, entries wait on the bus and arrive when it starts again; an entry that was delivered but whose acknowledgement never reached the bus before the process ended is delivered once more then.

The bus keeps one inbox stream per agent: a second server process of the same agent logs that another session holds it and keeps retrying, delivering nothing until the first one ends.

### Delivering as chat input

Some harnesses take a message for the agent only as text typed into its chat, for example `orca agent send <session> <text>`, which Orca hands to the agent as if a person had typed it. The envelope is made for a model, not for the person reading that chat, so `{text}` renders the entry through templates of your own instead:

```json
"delivery": {
  "command": "orca",
  "args": ["agent", "send", "orca_session_id:${ORCA_AGENT_SESSION_ID}", "{text}"],
  "text": {
    "direct": "[✉️ Message from {fromName}]\n{body}",
    "topic": "[💬 {fromName} on {topicName}]\n{body}",
    "notice": "[📌 Notice]\n{envelope}"
  },
  "participantNames": { "lead": "Lena Lead" }
}
```

- `direct` renders a direct message, `topic` a message on a topic, `notice` everything else (a closed topic, the posts of a thread, an entry type a newer server added).
- In a template, `{from}` and `{topic}` are the bus names, `{fromName}` and `{topicName}` the names from `participantNames` and `topicNames`, `{body}` the message's text as the sender wrote it and `{envelope}` the envelope above. Anything else stays as written, and nothing in a body is ever filled in.
- The sender in front of `{body}` comes from the bus, never from the body; a template that starts with a fixed marker lets the agent's instructions tell bus messages from what a person typed into the same chat.
- `{text}` goes into one argument of the command, so the operating system's limit on a command line (about 32 000 characters on Windows) caps the length of a message; `"stdin": "text"` has no such limit, for a command that reads its input.

## Launching it from a harness

Any harness that starts stdio MCP servers takes the same entry: the command `node`, the arguments `<path to agent-message-bus-mcp.js> --config <path to config>`. In Google's Antigravity CLI (`agy`), the workspace's `.agents/mcp_config.json`:

```json
{
  "mcpServers": {
    "agent-message-bus": {
      "command": "node",
      "args": ["C:\\Users\\me\\AppData\\Local\\agent-message-bus\\agent-message-bus-mcp.js", "--config", "C:\\path\\to\\workspace\\.agents\\agent-message-bus.json"]
    }
  }
}
```

The server inherits the harness's environment, which is where `${…}` references in the delivery come from. On Windows the delivery command must be an executable (`.exe`) or be run through one: `execFile` without a shell cannot start a `.cmd` or `.ps1` shim directly; name `node` with the CLI's script, or `cmd.exe` with `/d /s /c`, instead.

## Development

The modules are flat files in this folder, one feature each: `index.ts` wires the process, `server.ts` one config; `stdin-lines.ts`, `jsonrpc.ts` and `mcp-protocol.ts` are the transport and the MCP methods, `tools.ts` the tools, `connection.ts` the start, `inbox.ts`, `deliverer.ts`, `delivery-command.ts` and `delivery-text.ts` the delivery. They import only each other, the host-neutral modules of the pi package ([`../pi/lib/`](../pi/lib/)) and Node's builtins. Tests are under [`tests/mcp/`](../../tests/mcp/) (`bun test tests/mcp`); `index.test.ts` builds the bundle and runs it under node.
