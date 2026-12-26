// extension/client/bus/client.ts
class BusError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "BusError";
  }
}
async function toBusError(response) {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed.error?.code === "string" && typeof parsed.error.message === "string")
      return new BusError(parsed.error.code, parsed.error.message);
  } catch {}
  return new BusError(`http_${response.status}`, text || response.statusText || `HTTP ${response.status}`);
}
function toAcceptedInvite(body) {
  const { name, space, token } = body ?? {};
  if (typeof name !== "string" || typeof space !== "string" || typeof token !== "string")
    throw new BusError("invalid_response", "accept: response has no token");
  return { name, space, token };
}
function callSignal({ signal, timeoutMs }) {
  const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
  if (signal && timeout)
    return AbortSignal.any([signal, timeout]);
  return signal ?? timeout;
}
function createClient(fetchFn = fetch) {
  async function request(url, init) {
    const response = await fetchFn(url, init);
    if (!response.ok)
      throw await toBusError(response);
    return response;
  }
  const auth = (token) => ({ Authorization: `Bearer ${token}` });
  return {
    async listTools(url, token) {
      const response = await request(`${url}/v1/tools`, { method: "GET", headers: auth(token) });
      return await response.json();
    },
    async callTool(url, token, name, args, options = {}) {
      const response = await request(`${url}/v1/tools/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { ...auth(token), "Content-Type": "application/json" },
        body: JSON.stringify(args),
        signal: callSignal(options),
        timeout: options.timeoutMs
      });
      const body = await response.json();
      if (!body || typeof body !== "object" || !("result" in body))
        throw new BusError("invalid_response", `${name}: response has no result`);
      return body.result;
    },
    openStream(url, token, signal) {
      return request(`${url}/v1/inbox/stream`, { method: "GET", headers: { ...auth(token), Accept: "text/event-stream" }, signal });
    },
    async acceptInvite(url, code) {
      const response = await request(`${url}/v1/invites/accept`, { method: "POST", headers: auth(code) });
      return toAcceptedInvite(await response.json());
    },
    async fetchGuide(url, token) {
      const response = await request(`${url}/v1/guide`, { method: "GET", headers: auth(token) });
      return response.text();
    }
  };
}
// extension/client/bus/errors.ts
function errorMessage(error) {
  if (error instanceof BusError)
    return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}
// extension/client/bus/entry.ts
function parseDeliveryClass(value) {
  return value === "interrupt" || value === "queue" || value === "deferred" ? value : "queue";
}

// extension/client/render/entry-label.ts
var LABELS = {
  direct_message: { about: "direct", ended: false },
  topic_message: { about: "topic", ended: false },
  topic_closed: { about: "topic", ended: true },
  thread_post: { about: "thread", ended: false },
  thread_removed: { about: "thread", ended: true },
  blackboard_removed: { about: "blackboard", ended: true }
};
var OTHER = { about: "other", ended: false };
function labelOf(e) {
  return Object.hasOwn(LABELS, e.type) ? LABELS[e.type] : OTHER;
}
function isPost(e) {
  return e.threadId !== undefined && parseDeliveryClass(e.class) !== "deferred";
}

// extension/client/render/escape.ts
var MARKER = /<(?=\s*\/?\s*(?:agent-bus-(?:entry|context)|irc|system-[a-z][a-z-]*)(?![\w-]))/gi;
function escapeBody(text) {
  return text.replace(MARKER, "&lt;");
}
function escapeTitle(title) {
  return escapeBody(title.replace(/\s+/g, " ").replaceAll('"', "\\\""));
}

// extension/client/render/iso-millis.ts
var RFC3339_UTC = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/;
function isoMillis(createdAt) {
  const match = RFC3339_UTC.exec(createdAt);
  if (match === null)
    return;
  return `${match[1]}.${(match[2] ?? "").padEnd(3, "0").slice(0, 3)}Z`;
}

// extension/client/render/envelope.ts
function postLabel(e) {
  return e.postId === undefined ? "" : ` · post ${e.postId}`;
}
function where(e) {
  const { about, ended } = labelOf(e);
  const title = escapeTitle(e.threadTitle ?? "");
  switch (about) {
    case "direct":
      return "direct";
    case "topic":
      return ended ? `topic #${e.topic} closed` : `topic #${e.topic}`;
    case "thread":
      return ended ? `thread ${e.threadId} "${title}" removed` : `thread ${e.threadId} "${title}" on ${e.blackboard}${postLabel(e)}`;
    case "blackboard":
      return `blackboard ${e.blackboard} removed`;
    case "other":
      return escapeTitle(e.type);
  }
}
function hintArgs(e, options, args) {
  return options.spaceInHints === false ? `{${args}}` : `{space: "${e.space}", ${args}}`;
}
function replyHint(e, options) {
  const { about, ended } = labelOf(e);
  if (ended || options.replyHints === false)
    return;
  const direct = `bus_send_direct ${hintArgs(e, options, `to: "${e.from}"`)}`;
  const topic = `bus_send_topic ${hintArgs(e, options, `topic: "${e.topic}"`)}`;
  const notJoined = `${e.from} has not joined ${e.space}, so a direct reply cannot reach it.`;
  switch (about) {
    case "direct":
      return e.senderNotJoined ? notJoined : `Reply: ${direct}.`;
    case "topic":
      if (e.topic === "all")
        return e.senderNotJoined ? notJoined : `Reply: ${direct}.`;
      return e.senderNotJoined ? `Reply: ${topic}. ${notJoined}` : `Reply: ${topic}, or ${direct}.`;
    case "thread": {
      const thread = hintArgs(e, options, `threadId: ${e.threadId}`);
      return `Earlier posts: bus_read_thread ${thread}. Answer: bus_add_post ${thread}.`;
    }
    case "blackboard":
    case "other":
      return;
  }
}
function openingTag(e) {
  const at = isoMillis(e.createdAt);
  return at === undefined ? "<agent-bus-entry>" : `<agent-bus-entry at="${at}">`;
}
function fence(e, body, hint) {
  const header = `${e.space} · ${where(e)} · from ${e.from}${e.critical ? " · CRITICAL" : ""}`;
  const lines = [openingTag(e), header, body, hint, "</agent-bus-entry>"];
  return lines.filter((line) => line !== undefined).join(`
`);
}
function envelope(e, options = {}) {
  return fence(e, e.body === undefined ? undefined : escapeBody(e.body), replyHint(e, options));
}
var NOTICE_LINES = 20;
var NOTICE_CHARS = 2048;
function headOf(lines) {
  const head = [];
  let size = 0;
  for (const line of lines.slice(0, NOTICE_LINES)) {
    size += line.length + (head.length > 0 ? 1 : 0);
    if (size > NOTICE_CHARS)
      break;
    head.push(line);
  }
  return head;
}
function cutLine(line) {
  const end = /[\uD800-\uDBFF]/.test(line[NOTICE_CHARS - 1]) ? NOTICE_CHARS - 1 : NOTICE_CHARS;
  return line.slice(0, end);
}
function noticeBody(body) {
  const lines = body.split(`
`);
  if (lines.length <= NOTICE_LINES && body.length <= NOTICE_CHARS)
    return escapeBody(body);
  const whole = headOf(lines);
  const shown = whole.length > 0 ? whole : [cutLine(lines[0])];
  const left = lines.length - whole.length;
  const rest = `${left} more ${left === 1 ? "line" : "lines"} left out.`;
  return `${escapeBody(shown.join(`
`))}
${rest}`;
}
function postNotice(entries, options = {}) {
  const last = entries.length - 1;
  return entries.map((e, i) => fence(e, e.body === undefined ? undefined : noticeBody(e.body), i === last ? replyHint(e, options) : undefined)).join(`
`);
}

// extension/client/render/details.ts
var BUS_MESSAGE_TYPE = "agent-bus";
function entryFields(e) {
  const { id, space, type, from, critical, class: cls, createdAt, body, topic, blackboard, threadId, threadTitle, postId } = e;
  return { id, space, type, from, critical, class: cls, createdAt, body, topic, blackboard, threadId, threadTitle, postId };
}
function message(content, entries) {
  return { customType: BUS_MESSAGE_TYPE, content, display: true, details: { entryIds: entries.map((e) => e.id), entries: entries.map(entryFields) } };
}
function busMessage(entry, options) {
  return message(envelope(entry, options), [entry]);
}
function noticeMessage(entries, options) {
  return message(postNotice(entries, options), entries);
}

// extension/client/delivery/consumption.ts
function consumedEntryIds(messages) {
  const ids = [];
  for (const message of messages) {
    if (message.customType !== BUS_MESSAGE_TYPE)
      continue;
    const details = message.details;
    for (const id of details?.entryIds ?? [])
      if (typeof id === "number")
        ids.push(id);
  }
  return ids;
}

// extension/client/context/context-handler.ts
var CONTEXT_MESSAGE_TYPE = "agent-bus-context";
function createContextHandler(deps) {
  let last;
  return (event) => {
    deps.consume(consumedEntryIds(event.messages));
    const content = deps.block();
    if (content === undefined)
      return;
    if (last?.content !== content)
      last = { role: "custom", customType: CONTEXT_MESSAGE_TYPE, content, display: false, timestamp: Date.now() };
    return { messages: [last, ...event.messages] };
  };
}
// extension/client/delivery/bus-events.ts
var ENTRY_CHANNEL = "agent-bus:entry";
var CONNECTION_CHANNEL = "agent-bus:connection";
var INSTANCE_CHANNEL = "agent-bus:instance";
var CALL_CHANNEL = "agent-bus:call";
function createBusEvents(events, who, warn) {
  const publish = (channel, data) => {
    try {
      events.emit(channel, data);
    } catch (error) {
      warn(`${channel} listener failed: ${errorMessage(error)}`);
    }
  };
  return {
    entry: (entry, deliverAs) => publish(ENTRY_CHANNEL, { entry, deliverAs }),
    connection: (state) => publish(CONNECTION_CHANNEL, { state, ...who() })
  };
}
function isAnnouncement(data) {
  const it = data;
  return typeof it?.instanceId === "string" && (it.kind === "hello" || it.kind === "present");
}
function announceInstance(events) {
  const instanceId = crypto.randomUUID();
  let deferred = false;
  events.on(INSTANCE_CHANNEL, (data) => {
    if (!isAnnouncement(data) || data.instanceId === instanceId || deferred)
      return;
    if (data.kind === "present")
      deferred = true;
    else
      events.emit(INSTANCE_CHANNEL, { instanceId, kind: "present" });
  });
  events.emit(INSTANCE_CHANNEL, { instanceId, kind: "hello" });
  return { deferred: () => deferred };
}
function isCall(data) {
  const call = data;
  const args = call?.args;
  return typeof call?.tool === "string" && typeof call.resolve === "function" && typeof call.reject === "function" && (args === undefined || typeof args === "object" && args !== null && !Array.isArray(args));
}
function answerCalls(events, run) {
  return events.on(CALL_CHANNEL, (data) => {
    if (!isCall(data))
      return;
    run(data.tool, data.args ?? {}).then(data.resolve, (error) => data.reject(error instanceof Error ? error : new Error(String(error))));
  });
}
// extension/client/delivery/delivery-class.ts
function phaseOf(mode, idle) {
  if (mode === "tui" || mode === "rpc")
    return idle ? "interactive-idle" : "interactive-busy";
  return idle ? "oneshot-idle" : "oneshot-busy";
}
function isBusy(phase) {
  return phase === "interactive-busy" || phase === "oneshot-busy";
}
function holdable(cls) {
  return cls === "queue";
}
// extension/client/bus/sse.ts
async function* readLines(body) {
  const decoder = new TextDecoder;
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf(`
`);
    while (newline !== -1) {
      yield buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf(`
`);
    }
  }
  buffer += decoder.decode();
  if (buffer)
    yield buffer.replace(/\r$/, "");
}
function dispatch(pending) {
  let frame;
  if (pending.data.length > 0) {
    frame = { event: pending.event || "message", data: pending.data.join(`
`) };
    if (pending.id !== undefined)
      frame.id = pending.id;
  }
  pending.id = undefined;
  pending.event = "";
  pending.data = [];
  return frame;
}
function applyLine(pending, line) {
  if (line.startsWith(":"))
    return;
  const colon = line.indexOf(":");
  const field = colon === -1 ? line : line.slice(0, colon);
  const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
  if (field === "data")
    pending.data.push(value);
  else if (field === "event")
    pending.event = value;
  else if (field === "id")
    pending.id = value;
}
async function* parseSse(body) {
  const pending = { id: undefined, event: "", data: [] };
  for await (const line of readLines(body)) {
    if (line !== "") {
      applyLine(pending, line);
      continue;
    }
    const frame = dispatch(pending);
    if (frame)
      yield frame;
  }
  const last = dispatch(pending);
  if (last)
    yield last;
}

// extension/client/delivery/inbox-loop.ts
var INITIAL_DELAY_MS = 1000;
var MAX_DELAY_MS = 30000;
function abortableSleep(ms, signal) {
  const { promise, resolve } = Promise.withResolvers();
  const timer = setTimeout(done, ms);
  function done() {
    clearTimeout(timer);
    signal.removeEventListener("abort", done);
    resolve();
  }
  signal.addEventListener("abort", done, { once: true });
  return promise;
}
function isRejected(error) {
  return error instanceof BusError && (error.code === "unauthenticated" || error.code === "forbidden");
}
async function consume(options, state, body) {
  for await (const frame of parseSse(body)) {
    if (frame.event !== "inbox")
      continue;
    const parsed = JSON.parse(frame.data);
    const entry = options.prepare ? await options.prepare(parsed) : parsed;
    if (options.signal.aborted)
      return;
    options.sink.deliver(entry);
    state.delay = INITIAL_DELAY_MS;
  }
}
async function consumeOpen(options, state, body) {
  options.onStream(true);
  try {
    await consume(options, state, body);
  } finally {
    options.onStream(false);
  }
}
async function report(error, options, state) {
  if (error instanceof BusError && error.code === "conflict") {
    if (!state.conflicted)
      await options.onConflict(error);
    state.conflicted = true;
    return false;
  }
  options.onError(error instanceof Error ? error : new Error(String(error)));
  return isRejected(error);
}
async function runInboxLoop(options) {
  const { client, getActive, signal, sleep = abortableSleep } = options;
  const state = { delay: INITIAL_DELAY_MS, conflicted: false };
  while (!signal.aborted) {
    const active = getActive();
    if (!active)
      return;
    try {
      const response = await client.openStream(active.url, active.token, signal);
      if (!response.body)
        throw new Error("inbox stream has no body");
      state.conflicted = false;
      await consumeOpen(options, state, response.body);
    } catch (error) {
      if (signal.aborted || await report(error, options, state))
        return;
    }
    if (signal.aborted)
      return;
    if (!state.conflicted)
      options.onRetry?.();
    await sleep(state.delay, signal);
    state.delay = Math.min(state.delay * 2, MAX_DELAY_MS);
  }
}
// extension/client/session/config.ts
import { Type } from "typebox";
import { Compile } from "typebox/compile";

// extension/client/bus/credentials.ts
function trimUrl(url) {
  return url.replace(/\/+$/, "");
}

// extension/client/session/ledger.ts
var READ = { annotations: { readOnlyHint: true } };
var REACHES_OTHERS = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
var IDEMPOTENT = { annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } };
var LEDGER = {
  bus_send_direct: { annotations: REACHES_OTHERS, send: "direct" },
  bus_list_topics: READ,
  bus_create_topic: { annotations: REACHES_OTHERS },
  bus_subscribe_topic: IDEMPOTENT,
  bus_unsubscribe_topic: IDEMPOTENT,
  bus_send_topic: { annotations: REACHES_OTHERS, send: "topic" },
  bus_list_topic_subscribers: READ,
  bus_close_topic: { annotations: { readOnlyHint: false, destructiveHint: true } },
  bus_list_participants: READ,
  bus_space_overview: READ,
  bus_wait: READ
};
var LEDGER_TOOLS = Object.keys(LEDGER);
function isLedgerTool(name) {
  return Object.hasOwn(LEDGER, name);
}
var WAIT_DESCRIPTION = "Waits for an inbox entry instead of ending your turn: returns as soon as one matches, or [] after timeoutSeconds. Entries that do not match still reach you as usual; one arriving during the wait ends it early with [] and follows right after.";

// extension/client/session/config.ts
var EXTENSION_NAME = "agent-message-bus";
var SettingsSchema = Type.Object({
  serverUrl: Type.Optional(Type.String({ minLength: 1 })),
  space: Type.Optional(Type.String({ minLength: 1 })),
  name: Type.Optional(Type.String({ minLength: 1 })),
  token: Type.Optional(Type.String({ minLength: 1 })),
  tools: Type.Optional(Type.Array(Type.Enum(LEDGER_TOOLS), { uniqueItems: true })),
  exposure: Type.Optional(Type.Enum(["direct", "deferred"])),
  guide: Type.Optional(Type.Enum(["server", "off"])),
  replyHints: Type.Optional(Type.Boolean()),
  staleTopicMessages: Type.Optional(Type.Enum(["deliver", "ack-unseen"]))
}, { additionalProperties: false });
var validateSettings = Compile(SettingsSchema);
function schemaProblems(raw) {
  const problems = [];
  for (const error of validateSettings.Errors(raw)) {
    if (error.keyword === "additionalProperties")
      continue;
    const message = error.keyword === "boolean" ? "unknown key" : error.message;
    problems.push(`${EXTENSION_NAME}${error.instancePath.replaceAll("/", ".")}: ${message}`);
  }
  return problems;
}
function resolveConfigValue(value, env) {
  const missing = [];
  const resolved = value.replace(/\$(?:([$!])|\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (_match, escaped, braced, bare) => {
    if (escaped)
      return escaped;
    const name = braced ?? bare ?? "";
    const envValue = env[name];
    if (!envValue)
      missing.push(name);
    return envValue ?? "";
  });
  return missing.length > 0 ? { missing } : { value: resolved };
}
function resolveToken(value, env, problems) {
  if (value.startsWith("!")) {
    problems.push(`${EXTENSION_NAME}.token: "!command" values are not supported, use "\${ENV_VAR}"`);
    return;
  }
  const resolved = resolveConfigValue(value, env);
  if ("value" in resolved)
    return resolved.value;
  for (const name of resolved.missing)
    problems.push(`${EXTENSION_NAME}.token: environment variable ${name} is not set`);
  return;
}
function required(value, key, problems, fallback) {
  if (value === undefined)
    problems.push(`${EXTENSION_NAME}.${key}: required${fallback ? ` (or ${fallback})` : ""}`);
  return value ?? "";
}
function configOf(values, fallback, env) {
  const problems = [];
  const serverUrl = required(values.serverUrl ?? fallback.url, "serverUrl", problems, "AGENT_BUS_URL");
  const space = required(values.space, "space", problems);
  const name = required(values.name, "name", problems);
  const token = values.token === undefined ? fallback.token : resolveToken(values.token, env, problems);
  if (values.token === undefined)
    required(token, "token", problems, "AGENT_BUS_TOKEN");
  if (problems.length > 0 || token === undefined)
    return { kind: "invalid", problems };
  return {
    kind: "valid",
    config: {
      serverUrl: trimUrl(serverUrl),
      space,
      name,
      token,
      tools: values.tools ?? LEDGER_TOOLS,
      exposure: values.exposure ?? "direct",
      guide: values.guide ?? "server",
      replyHints: values.replyHints ?? true,
      staleTopicMessages: values.staleTopicMessages ?? "deliver"
    }
  };
}
function envelopeOptions({ replyHints }) {
  return { spaceInHints: false, replyHints };
}
function loadConfig(raw, fallback, env) {
  if (raw === undefined && fallback.url === undefined && fallback.token === undefined)
    return { kind: "absent" };
  const values = raw ?? {};
  if (!validateSettings.Check(values))
    return { kind: "invalid", problems: schemaProblems(values) };
  return configOf(values, fallback, { ...env, AGENT_BUS_URL: fallback.url, AGENT_BUS_TOKEN: fallback.token });
}
// extension/client/session/process-state.ts
function consumeFallback(env) {
  const fallback = {};
  if (env.AGENT_BUS_URL)
    fallback.url = env.AGENT_BUS_URL;
  if (env.AGENT_BUS_TOKEN)
    fallback.token = env.AGENT_BUS_TOKEN;
  delete env.AGENT_BUS_URL;
  delete env.AGENT_BUS_TOKEN;
  return fallback;
}
// extension/client/bus/health.ts
var PROTOCOL_HEADER = "Agent-Bus-Protocol";
async function probeProtocol(fetchFn, url) {
  const response = await fetchFn(`${url.replace(/\/+$/, "")}/healthz`, { method: "GET", headers: {} });
  if (!response.ok)
    throw new Error(`health probe: ${response.status} ${response.statusText}`);
  const header = response.headers.get(PROTOCOL_HEADER);
  if (!header)
    return;
  const protocol = Number.parseInt(header, 10);
  return Number.isNaN(protocol) ? undefined : protocol;
}

// extension/client/version/server-protocol.ts
var MIN_SERVER_PROTOCOL = 2;
function tooOld(found, url) {
  if (found !== undefined && found >= MIN_SERVER_PROTOCOL)
    return;
  return `the server at ${url} is too old (protocol ${found ?? "none"}, this plugin needs ${MIN_SERVER_PROTOCOL}); upgrade the agent-message-bus server`;
}

// extension/client/connection/start.ts
var INITIAL_DELAY_MS2 = 1000;
var MAX_DELAY_MS2 = 30000;
var TOKEN_REJECTED = "token rejected";
function isWho(value) {
  const who = value;
  return typeof who?.name === "string" && Array.isArray(who.spaces);
}
function checkIdentity(config, who) {
  if (!isWho(who))
    return { kind: "refused", notice: "bus_whoami: unexpected result" };
  if (who.name !== config.name)
    return { kind: "refused", notice: `the token belongs to "${who.name}", not to the configured name "${config.name}"` };
  const space = who.spaces.find((entry) => entry.name === config.space);
  if (!space)
    return { kind: "refused", notice: `"${who.name}" is not in the configured space "${config.space}"` };
  return { kind: "confirmed", role: space.role };
}
async function attempt(config, deps) {
  let protocol;
  try {
    protocol = await probeProtocol(deps.fetchFn, config.serverUrl);
  } catch {
    return "retry";
  }
  const refusal = tooOld(protocol, config.serverUrl);
  if (refusal)
    return { kind: "refused", notice: refusal };
  try {
    const identity = checkIdentity(config, await deps.client.callTool(config.serverUrl, config.token, "bus_whoami", {}));
    if (identity.kind === "refused")
      return identity;
    return { kind: "connected", role: identity.role, tools: await deps.client.listTools(config.serverUrl, config.token) };
  } catch (error) {
    return isRejected(error) ? { kind: "refused", notice: TOKEN_REJECTED } : "retry";
  }
}
async function startRuntime(config, deps) {
  for (let delay = INITIAL_DELAY_MS2;!deps.signal.aborted; delay = Math.min(delay * 2, MAX_DELAY_MS2)) {
    const outcome = await attempt(config, deps);
    if (deps.signal.aborted)
      break;
    if (outcome !== "retry")
      return outcome;
    await deps.sleep(delay, deps.signal);
  }
  return { kind: "aborted" };
}

// extension/client/context/context-block.ts
var OPEN = "<agent-bus-context>";
var CLOSE = "</agent-bus-context>";
var quoted = (names) => names.length > 0 ? names.map((name) => `\`${name}\``).join(", ") : "none";
var sorted = (names) => names.toSorted();
var spacesAs = (id, role) => sorted(id.spaces.filter((space) => space.role === role).map((space) => space.name));
function memberLines(id) {
  return [
    `You are member \`${id.name}\` on the agent message bus at ${id.url}.`,
    `Your space: \`${id.space}\`. Its leaders: ${quoted(sorted(id.leadersOfSpace ?? []))}. Direct messages from a leader or an admin are your orders.`
  ];
}
function leaderLines(id) {
  const led = spacesAs(id, "leader");
  const spaces = led.length > 0 ? `Spaces you lead: ${quoted(led)}.` : "You lead no space yet: create one with bus_create_space.";
  return [`You are leader \`${id.name}\` on the agent message bus at ${id.url}.`, spaces];
}
function adminLines(id) {
  const joined = spacesAs(id, "admin");
  const reach = joined.length > 0 ? `You joined: ${quoted(joined)}. Participants there can message you.` : "You joined no space: nobody can message you until you join one with bus_join_space.";
  const all = sorted(id.allSpaces ?? []);
  const lines = [`You are admin \`${id.name}\` on the agent message bus at ${id.url}. You act as a leader in every space without joining it.`, reach];
  return all.length > 0 ? [...lines, `Spaces: ${quoted(all)}.`] : lines;
}
var IDENTITY_LINES = { member: memberLines, leader: leaderLines, admin: adminLines };
function mainBlock(id, guide, hostLines) {
  const tail = guide === undefined ? [] : ["", escapeBody(guide.trimEnd())];
  return [OPEN, ...IDENTITY_LINES[id.kind](id), ...hostLines, ...tail, CLOSE].join(`
`);
}

// extension/client/context/guide.ts
function createGuide(fetchGuide, warn) {
  let text;
  let warned = false;
  let generation = 0;
  return {
    text: () => text,
    async load() {
      const mine = ++generation;
      try {
        const loaded = await fetchGuide();
        if (mine !== generation)
          return;
        text = loaded;
        warned = false;
      } catch (error) {
        if (mine !== generation)
          return;
        text = undefined;
        if (!warned)
          warn(`guide not loaded: ${errorMessage(error)}`);
        warned = true;
      }
    }
  };
}

// extension/client/context/identity-cache.ts
function isWho2(value) {
  const who = value;
  return typeof who?.name === "string" && (who.kind === "admin" || who.kind === "leader" || who.kind === "member") && Array.isArray(who.spaces);
}
var names = (value, keep = () => true) => Array.isArray(value) ? value.filter(keep).flatMap((item) => typeof item?.name === "string" ? [item.name] : []) : [];
async function readIdentity(client, active) {
  const call = (name, args = {}) => client.callTool(active.url, active.token, name, args);
  const who = await call("bus_whoami");
  if (!isWho2(who))
    throw new BusError("invalid_response", "bus_whoami: unexpected result");
  const identity = { kind: who.kind, name: who.name, url: active.url, spaces: who.spaces };
  if (who.kind === "admin")
    return { ...identity, allSpaces: names(await call("bus_list_spaces")) };
  const space = who.space ?? who.spaces[0]?.name;
  if (who.kind !== "member" || space === undefined)
    return identity;
  const leaders = names(await call("bus_list_participants", { space }), (item) => item.role === "leader");
  return { ...identity, space, leadersOfSpace: leaders };
}
function createIdentityCache(deps) {
  let cached;
  let generation = 0;
  return {
    current() {
      const active = deps.getActive();
      return active && cached?.token === active.token ? cached.identity : undefined;
    },
    async refresh() {
      const mine = ++generation;
      const active = deps.getActive();
      if (!active) {
        cached = undefined;
        return;
      }
      try {
        const identity = await readIdentity(deps.client, active);
        if (mine === generation)
          cached = { token: active.token, identity };
      } catch (error) {
        if (mine === generation && error instanceof BusError && error.code === "unauthenticated")
          cached = undefined;
      }
    },
    clear() {
      generation++;
      cached = undefined;
    }
  };
}

// extension/client/delivery/bus-wait.ts
var WAIT_TOOL = "bus_wait";
var DEFAULT_SECONDS = 30;
var MAX_SECONDS = 300;
var TRANSPORT_MARGIN_MS = 1e4;
function waitSeconds({ timeoutSeconds = DEFAULT_SECONDS }) {
  if (timeoutSeconds < 1 || timeoutSeconds > MAX_SECONDS)
    throw new BusError("invalid", `timeoutSeconds must be 1..${MAX_SECONDS}`);
  return timeoutSeconds;
}
var isEntry = (value) => typeof value?.id === "number";
async function local(source, args, ms, signal) {
  const filter = { from: args.from, threadId: args.threadId, after: args.after };
  const held = source.takeHeld(filter);
  return held.length > 0 ? held : source.awaitEntry(filter, ms, signal);
}
async function forwarded(args, seconds, deps, signal) {
  const deadline = Date.now() + seconds * 1000;
  for (let call = args;; ) {
    const result = await deps.forward(call, waitSeconds(call) * 1000 + TRANSPORT_MARGIN_MS, signal);
    if (!Array.isArray(result) || !result.every(isEntry))
      return result;
    const entries = deps.claims.claimFromServer(result);
    const left = deadline - Date.now();
    if (entries.length > 0 || result.length === 0 || left <= 0)
      return entries;
    call = { ...args, after: Math.max(call.after ?? 0, ...result.map((entry) => entry.id)), timeoutSeconds: Math.ceil(left / 1000) };
    const source = deps.source();
    if (source)
      return local(source, call, left, signal);
  }
}
async function busWait(args, deps, signal) {
  const seconds = waitSeconds(args);
  const source = deps.source();
  return source ? local(source, args, seconds * 1000, signal) : forwarded(args, seconds, deps, signal);
}
function waitSchema(schema) {
  const { after: _after, ...properties } = schema.properties ?? {};
  return { ...schema, properties };
}
function waitText(value, options) {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isEntry))
    return;
  return value.map((entry) => envelope(entry, options)).join(`
`);
}
function serverWait(client, getActive, reach, notActive) {
  return async (args, timeoutMs, signal) => {
    const current = getActive();
    if (!current)
      throw notActive();
    const result = await client.callTool(current.url, current.token, WAIT_TOOL, { ...args }, { timeoutMs, signal });
    return Array.isArray(result) ? Promise.all(result.map((entry) => reach.mark(entry))) : result;
  };
}

// extension/client/delivery/acker.ts
function createAcker(deps) {
  return async (upTo) => {
    const active = deps.getActive();
    if (!active)
      return;
    try {
      await deps.client.callTool(active.url, active.token, "bus_inbox_ack", { upTo });
    } catch (error) {
      deps.warn(errorMessage(error));
    }
  };
}

// extension/client/delivery/waiters.ts
function matches(filter, entry) {
  if (filter.from !== undefined && entry.from !== filter.from)
    return false;
  if (filter.threadId !== undefined && entry.threadId !== filter.threadId)
    return false;
  return filter.after === undefined || entry.id > filter.after;
}
function createWaiters() {
  const waiters = [];
  return {
    wait(filter, ms, signal) {
      if (signal?.aborted)
        return Promise.resolve([]);
      const { promise, resolve } = Promise.withResolvers();
      const waiter = {
        filter,
        done: (entries) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", nothing);
          waiters.splice(waiters.indexOf(waiter), 1);
          resolve(entries);
        }
      };
      const nothing = () => waiter.done([]);
      const timer = setTimeout(nothing, ms);
      signal?.addEventListener("abort", nothing, { once: true });
      waiters.push(waiter);
      return promise;
    },
    take(entry) {
      const waiter = waiters.find((w) => matches(w.filter, entry));
      waiter?.done([entry]);
      return waiter !== undefined;
    },
    cancel() {
      for (const waiter of [...waiters])
        waiter.done([]);
    }
  };
}

// extension/client/delivery/post-notices.ts
var NOTICE_WINDOW_MS = 1500;
function isPostNotice(entry) {
  return isPost(entry) && holdable(parseDeliveryClass(entry.class));
}
function threadKey(e) {
  return JSON.stringify([e.space, e.blackboard, e.threadId]);
}
function takeFrom(group, filter) {
  const taken = group.entries.filter((e) => matches(filter, e));
  group.entries = group.entries.filter((e) => !matches(filter, e));
  return taken;
}
function createPostNotices(deps) {
  const groups = new Map;
  const remove = (key, group) => {
    clearTimeout(group.timer);
    groups.delete(key);
    return group.entries;
  };
  const flush = (key) => {
    const group = groups.get(key);
    if (group)
      deps.flush(remove(key, group));
  };
  return {
    hold(entry) {
      const key = threadKey(entry);
      const group = groups.get(key);
      if (group)
        group.entries.push(entry);
      else
        groups.set(key, { entries: [entry], timer: setTimeout(() => flush(key), deps.windowMs) });
    },
    holds: (entry) => groups.has(threadKey(entry)),
    take(filter) {
      const taken = [...groups].flatMap(([key, group]) => {
        const matching = takeFrom(group, filter);
        if (group.entries.length === 0)
          remove(key, group);
        return matching;
      });
      return taken.toSorted((a, b) => a.id - b.id);
    },
    clear() {
      for (const [key, group] of [...groups])
        remove(key, group);
    }
  };
}

// extension/client/delivery/entry-routing.ts
function createRouting(deps, waiters) {
  const handOver = (entries) => {
    const message = isPostNotice(entries[0]) ? noticeMessage(entries, deps.envelope) : busMessage(entries[0], deps.envelope);
    const cls = parseDeliveryClass(entries[0].class);
    deps.handOver(message, cls, deps.phase());
    if (deps.endWaitOnHandOver && cls !== "deferred")
      waiters.cancel();
  };
  const flush = (entries) => {
    try {
      handOver(entries);
    } catch (error) {
      deps.warn(errorMessage(error));
    }
  };
  const notices = createPostNotices({ windowMs: NOTICE_WINDOW_MS, flush });
  const route = (entry) => {
    if (waiters.take(entry))
      return;
    if (isPostNotice(entry) && (isBusy(deps.phase()) || notices.holds(entry)))
      notices.hold(entry);
    else
      handOver([entry]);
  };
  return { route, notices };
}

// extension/client/delivery/hand-over-progress.ts
function createHandOverProgress() {
  let highest = 0;
  const waiters = [];
  const remove = (waiter) => waiters.splice(waiters.indexOf(waiter), 1);
  return {
    advance(id) {
      highest = Math.max(highest, id);
      for (const waiter of waiters.filter((w) => w.id <= highest)) {
        clearTimeout(waiter.timer);
        remove(waiter);
        waiter.done(true);
      }
    },
    until(id, ms) {
      if (highest >= id)
        return Promise.resolve(true);
      const { promise, resolve } = Promise.withResolvers();
      const timer = setTimeout(() => {
        remove(waiter);
        resolve(false);
      }, ms);
      const waiter = { id, done: resolve, timer };
      waiters.push(waiter);
      return promise;
    }
  };
}

// extension/client/delivery/inbox-ledger.ts
function createWatermark() {
  const order = [];
  const known = new Set;
  const consumed = new Set;
  let next = 0;
  return {
    delivered(id) {
      if (known.has(id))
        return;
      known.add(id);
      order.push(id);
    },
    consumed(ids) {
      for (const id of ids)
        consumed.add(id);
      const before = next;
      while (next < order.length && consumed.has(order[next]))
        next++;
      return next !== before ? order[next - 1] : undefined;
    }
  };
}
function createHandOvers() {
  const handedOver = new Set;
  const claimed = new Set;
  return {
    arrival(id) {
      if (claimed.has(id))
        return "claimed";
      if (handedOver.has(id))
        return "replay";
      handedOver.add(id);
      return "new";
    },
    claim(entries) {
      const unseen = entries.filter((entry) => !handedOver.has(entry.id));
      for (const entry of unseen) {
        handedOver.add(entry.id);
        claimed.add(entry.id);
      }
      return unseen;
    }
  };
}
function createInboxLedger(deps) {
  const watermark = createWatermark();
  const handOvers = createHandOvers();
  const waiters = createWaiters();
  const { route, notices } = createRouting(deps, waiters);
  const progress = createHandOverProgress();
  const consumed = (ids) => {
    const upTo = watermark.consumed(ids);
    if (upTo !== undefined)
      deps.ack(upTo);
  };
  const taken = (entries) => {
    if (entries.length > 0)
      consumed(entries.map((entry) => entry.id));
    return entries;
  };
  return {
    deliver(entry) {
      watermark.delivered(entry.id);
      const arrival = handOvers.arrival(entry.id);
      if (arrival === "claimed" || arrival === "new" && deps.unseen?.(entry))
        consumed([entry.id]);
      else if (arrival === "new")
        route(entry);
      progress.advance(entry.id);
    },
    takeHeld: (filter) => taken(notices.take(filter)),
    awaitEntry: async (filter, ms, signal) => taken(await waiters.wait(filter, ms, signal)),
    claimFromServer: (entries) => taken(handOvers.claim(entries)),
    consumed,
    handedUpTo: progress.until,
    stop() {
      notices.clear();
      waiters.cancel();
    }
  };
}

// extension/client/delivery/conflict.ts
async function whoamiName(client, active) {
  try {
    const me = await client.callTool(active.url, active.token, "bus_whoami", {});
    return typeof me?.name === "string" && me.name ? me.name : undefined;
  } catch {
    return;
  }
}
async function conflictWarning(client, active) {
  const name = await whoamiName(client, active);
  return `another session is already connected as ${name ?? "this agent"}; inbox not delivered here`;
}

// extension/client/delivery/inbox-runner.ts
function createInboxRunner({ client, getActive, warn, sleep, prepare, onState, onConflict = warn, onRejected }) {
  let loop;
  let streamed;
  let open = false;
  async function conflicted() {
    onState?.("conflict");
    const current = getActive();
    if (current)
      onConflict(await conflictWarning(client, current));
  }
  return {
    start(sink) {
      const current = new AbortController;
      loop = current;
      streamed = sink;
      const onError = (error) => {
        if (isRejected(error) && onRejected)
          onRejected();
        else
          warn(error.message);
      };
      const onStream = (isOpen) => {
        if (loop !== current)
          return;
        open = isOpen;
        if (isOpen)
          onState?.("connected");
      };
      const onRetry = () => onState?.("retrying");
      runInboxLoop({ client, getActive, signal: current.signal, sleep, sink, prepare, onError, onConflict: conflicted, onStream, onRetry }).catch((error) => warn(errorMessage(error)));
    },
    stop() {
      loop?.abort();
      loop = undefined;
      open = false;
      streamed?.stop();
      streamed = undefined;
    },
    isOpen: () => open
  };
}

// extension/client/delivery/sender-reach.ts
function offersDirectReply(entry) {
  const { about, ended } = labelOf(entry);
  return !ended && (about === "direct" || about === "topic");
}
function createSenderReach(deps) {
  let known = new Map;
  let reading = new Map;
  function read(space) {
    const running = reading.get(space);
    if (running)
      return running;
    const [cache, pending] = [known, reading];
    const names = deps.participants(space).then((list) => {
      const set = new Set(list);
      cache.set(space, set);
      return set;
    }).finally(() => pending.delete(space));
    pending.set(space, names);
    return names;
  }
  return {
    async mark(entry) {
      try {
        if (!offersDirectReply(entry) || known.get(entry.space)?.has(entry.from))
          return entry;
        return (await read(entry.space)).has(entry.from) ? entry : { ...entry, senderNotJoined: true };
      } catch {
        return entry;
      }
    },
    forget() {
      known = new Map;
      reading = new Map;
    }
  };
}
var PARTICIPANTS_TIMEOUT_MS = 5000;
function participantsReader(client, getActive, notActive) {
  return async (space) => {
    const current = getActive();
    if (!current)
      throw notActive();
    const list = await client.callTool(current.url, current.token, "bus_list_participants", { space }, { timeoutMs: PARTICIPANTS_TIMEOUT_MS });
    if (!Array.isArray(list))
      throw new BusError("invalid_response", "bus_list_participants: unexpected result");
    return list.flatMap((item) => typeof item?.name === "string" ? [item.name] : []);
  };
}

// extension/client/session/inbox.ts
var SLICE_SECONDS = 20;
var SLICE_MARGIN_MS = 1e4;
function slicedForward(forward, now = Date.now) {
  return async (args, _timeoutMs, signal) => {
    const deadline = now() + (args.timeoutSeconds ?? 30) * 1000;
    for (;; ) {
      const seconds = Math.min(SLICE_SECONDS, Math.ceil((deadline - now()) / 1000));
      const slice = { ...args, timeoutSeconds: seconds };
      const result = await forward(slice, seconds * 1000 + SLICE_MARGIN_MS, signal);
      if (!Array.isArray(result) || result.length > 0 || deadline - now() < 1000)
        return result;
    }
  };
}
function createSessionInbox(deps) {
  const { host, client, getActive, warn } = deps;
  const ledger = createInboxLedger({
    phase: () => host.phase(),
    handOver: (message, cls, phase) => {
      const deliverAs = host.handOver(message, cls, phase);
      for (const entry of message.details.entries)
        host.entry(entry, deliverAs);
    },
    warn,
    ack: createAcker({ client, getActive, warn }),
    envelope: deps.envelope,
    endWaitOnHandOver: true,
    unseen: deps.unseen
  });
  const reach = createSenderReach({ participants: participantsReader(client, getActive, deps.notActive) });
  const runner = createInboxRunner({
    client,
    getActive,
    warn,
    sleep: deps.sleep,
    prepare: reach.mark,
    onState: (state) => {
      if (state === "connected")
        deps.opened();
      deps.connection(state);
    },
    onConflict: deps.conflict,
    onRejected: deps.rejected
  });
  return {
    open: () => runner.start(ledger),
    stop: runner.stop,
    consume: (ids) => ledger.consumed(ids),
    wait: {
      source: () => runner.isOpen() ? ledger : undefined,
      claims: ledger,
      forward: slicedForward(serverWait(client, getActive, reach, deps.notActive))
    }
  };
}

// extension/client/render/send-receipt.ts
function isReceipt(value) {
  const receipt = value;
  return typeof receipt?.to === "string" && (receipt.delivery === "live" || receipt.delivery === "queued");
}
function receiptsOf(result) {
  const receipts = result?.receipts;
  return Array.isArray(receipts) && receipts.every(isReceipt) ? receipts : undefined;
}
function directText(receipts) {
  if (receipts.length === 0)
    return;
  return receipts.map((r) => r.delivery === "live" ? `Delivered to ${r.to}.` : `Queued for ${r.to}; it is not connected right now.`).join(" ");
}
function topicText(receipts) {
  const ordered = [...receipts.filter((r) => r.delivery === "live"), ...receipts.filter((r) => r.delivery === "queued")];
  const list = ordered.map((r) => `${r.to} ${r.delivery}`).join(", ");
  return `Delivered to ${receipts.length} subscriber(s)${list ? `: ${list}` : ""}.`;
}
function receiptText(kind, result) {
  const receipts = receiptsOf(result);
  if (!receipts)
    return;
  return kind === "direct" ? directText(receipts) : topicText(receipts);
}

// extension/client/session/tools.ts
function modelSchema(schema, role) {
  const hidden = new Set(role === "member" ? ["space", "critical"] : ["space"]);
  const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([key]) => !hidden.has(key)));
  const required = schema.required?.filter((key) => !hidden.has(key));
  return { ...schema, properties, ...required ? { required } : {} };
}
function refuseSpace(args) {
  if ("space" in args)
    throw new BusError("invalid", "space is fixed by the configuration; leave it out");
}
function resultText(tool, value, envelope) {
  const row = LEDGER[tool];
  const text = tool === "bus_wait" ? waitText(value, envelope) : row.send ? receiptText(row.send, value) : undefined;
  return text ?? JSON.stringify(value);
}
async function runTool(deps, tool, args, signal) {
  try {
    return resultText(tool, await deps.call(tool, args, signal), deps.envelope);
  } catch (error) {
    throw new Error(errorMessage(error), { cause: error });
  }
}
function definition(remote, name, deps) {
  const wait = name === "bus_wait";
  return {
    name,
    description: wait ? WAIT_DESCRIPTION : remote.description,
    inputSchema: wait ? waitSchema(remote.inputSchema) : modelSchema(remote.inputSchema, deps.role),
    annotations: LEDGER[name].annotations,
    execute: (args, signal) => runTool(deps, name, args, signal)
  };
}
function busTools(remote, selected, deps) {
  const served = new Map(remote.map((tool) => [tool.name, tool]));
  return LEDGER_TOOLS.filter((tool) => selected.includes(tool)).flatMap((tool) => {
    const server = served.get(tool);
    return server ? [definition(server, tool, deps)] : [];
  });
}

// extension/client/session/runtime.ts
var unavailable = (why) => new BusError("unavailable", why);
var notActive = () => unavailable("the bus extension is not active");
function staleTopic(state) {
  return (entry) => labelOf(entry).about === "topic" && state.firstStreamOpenAt !== undefined && Date.parse(entry.createdAt) < state.firstStreamOpenAt;
}
function createBusSession(deps) {
  const { config, client, host } = deps;
  const abort = new AbortController;
  const report = (message) => {
    if (!abort.signal.aborted)
      host.report(message, false);
  };
  const reportPassing = (message) => {
    if (!abort.signal.aborted)
      host.report(message, true);
  };
  const credentials = { url: config.serverUrl, token: config.token };
  let active = false;
  let status = "connecting";
  let state;
  let offered = [];
  const getActive = () => active ? credentials : undefined;
  const identity = createIdentityCache({ client, getActive });
  const envelope = envelopeOptions(config);
  const toolRuns = { envelope, call };
  const guide = createGuide(() => client.fetchGuide(config.serverUrl, config.token), reportPassing);
  const withGuide = config.guide === "server" && config.exposure === "direct";
  const connection = (next) => {
    state = next;
    host.connection(next);
  };
  const inbox = createSessionInbox({
    host,
    client,
    getActive,
    notActive,
    warn: reportPassing,
    conflict: report,
    envelope,
    connection,
    unseen: config.staleTopicMessages === "ack-unseen" ? staleTopic(deps.state) : undefined,
    opened: () => void (deps.state.firstStreamOpenAt ??= deps.now()),
    rejected: () => deactivate(TOKEN_REJECTED),
    sleep: deps.sleep
  });
  function deactivate(reason) {
    active = false;
    if (abort.signal.aborted)
      return;
    status = `inactive: ${reason}`;
    host.withdrawTools(offered);
    connection("logged-out");
    report(`${reason}; bus tools deactivated`);
  }
  async function call(tool, args, signal) {
    if (!active)
      throw notActive();
    refuseSpace(args);
    if (tool === "bus_wait")
      return busWait(args, inbox.wait, signal);
    return client.callTool(config.serverUrl, config.token, tool, { ...args, space: config.space }, { signal });
  }
  function offer(remote, role) {
    const tools = busTools(remote, config.tools, { ...toolRuns, role });
    offered = tools.map((tool) => tool.name);
    host.offerTools(tools, config.exposure);
  }
  async function begin() {
    const outcome = await startRuntime(config, { client, fetchFn: deps.fetchFn, sleep: deps.sleep, signal: abort.signal });
    if (outcome.kind === "aborted")
      return;
    if (outcome.kind === "refused") {
      status = `inactive: ${outcome.notice}`;
      return report(outcome.notice);
    }
    active = true;
    await Promise.all([identity.refresh(), withGuide ? guide.load() : undefined]);
    if (abort.signal.aborted)
      return;
    offer(outcome.tools, outcome.role);
    status = "active";
    inbox.open();
  }
  begin().catch((error) => {
    active = false;
    status = `inactive: ${errorMessage(error)}`;
    report(errorMessage(error));
  });
  return {
    status: () => status === "active" && state ? `active, inbox ${state}` : status,
    connection: () => state,
    consume: inbox.consume,
    block() {
      const id = identity.current();
      if (!id)
        return;
      return mainBlock(id, withGuide ? guide.text() : undefined, host.contextLines(config.space, config.exposure));
    },
    async call(tool, args, signal) {
      return call(ledgerTool(tool), args, signal);
    },
    async run(tool, args, signal) {
      try {
        return { isError: false, text: await runTool(toolRuns, ledgerTool(tool), args, signal) };
      } catch (error) {
        return { isError: true, text: errorMessage(error) };
      }
    },
    stop() {
      abort.abort();
      inbox.stop();
    }
  };
}
function ledgerTool(name) {
  if (!isLedgerTool(name))
    throw unavailable(`${name} is not a tool of this extension`);
  return name;
}
// extension/client/session/turn-lines.ts
var END_TURN = "Nothing to do? End your turn: bus entries start a turn by themselves.";
function turnLines(space, exposure) {
  if (exposure === "deferred")
    return [END_TURN];
  return [`${END_TURN} Use bus_wait only to wait for a specific reply.`, `Every bus tool acts in space \`${space}\`.`, "Use the bus tools, not curl."];
}
// extension/pi/adapter/describe.ts
function describeSettings(result, status) {
  if (result.kind === "absent")
    return `${EXTENSION_NAME}: not configured (no "${EXTENSION_NAME}" key in settings.json, no AGENT_BUS_URL or AGENT_BUS_TOKEN)`;
  if (result.kind === "invalid")
    return [`${EXTENSION_NAME}: inactive, the settings have problems:`, ...result.problems].join(`
`);
  const shown = { ...result.config, token: result.config.token ? "<set>" : "<unset>" };
  return [`${EXTENSION_NAME}: ${status ?? "not started"}`, JSON.stringify(shown, null, 2)].join(`
`);
}

// extension/pi/adapter/mechanisms.ts
var STEER_OR_WAKE = { deliverAs: "steer", triggerTurn: true };
var STEER = { deliverAs: "steer", triggerTurn: false };
var NEXT_TURN = { deliverAs: "nextTurn", triggerTurn: false };
var URGENT = {
  "interactive-busy": STEER_OR_WAKE,
  "interactive-idle": STEER_OR_WAKE,
  "oneshot-busy": STEER,
  "oneshot-idle": NEXT_TURN
};
function piMechanism(cls, phase) {
  return cls === "deferred" ? NEXT_TURN : URGENT[phase];
}

// extension/pi/adapter/host.ts
function createPiHost(pi, ctx, { name, space }, report) {
  const events = createBusEvents(pi.events, () => ({ agent: name, space }), report);
  return {
    phase: () => phaseOf(ctx.mode, ctx.isIdle()),
    handOver(message, cls, phase) {
      const mechanism = piMechanism(cls, phase);
      pi.sendMessage(message, mechanism);
      return mechanism.deliverAs;
    },
    offerTools(tools, exposure) {
      for (const tool of tools)
        pi.registerTool(piTool(tool, exposure));
    },
    withdrawTools(names) {
      const withdrawn = new Set(names);
      pi.setActiveTools(pi.getActiveTools().filter((active) => !withdrawn.has(active)));
    },
    entry: events.entry,
    connection: events.connection,
    contextLines: turnLines,
    report
  };
}
function piTool({ name, description, inputSchema, annotations, execute }, exposure) {
  return {
    name,
    label: name,
    description,
    parameters: inputSchema,
    exposure,
    annotations,
    async execute(_toolCallId, params, signal) {
      return { content: [{ type: "text", text: await execute(params, signal) }], details: undefined };
    }
  };
}

// extension/pi/adapter/process-state.ts
var SLOT = Symbol.for("@till-muellers/agent-message-bus-pi/process-state");
function processState(env = process.env) {
  const slots = globalThis;
  slots[SLOT] ??= { env: consumeFallback(env) };
  return slots[SLOT];
}

// extension/pi/adapter/settings-command.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
var USAGE = `Usage: /${EXTENSION_NAME} [reload | set <key> <value> [--project]]`;
function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
function parseCommand(args) {
  const words = args.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0)
    return { verb: "show" };
  if (words.length === 1 && words[0] === "reload")
    return { verb: "reload" };
  if (words[0] !== "set")
    return { verb: "usage" };
  const project = words.at(-1) === "--project";
  const [, key, ...rest] = project ? words.slice(0, -1) : words;
  if (!key || rest.length === 0)
    return { verb: "usage" };
  return { verb: "set", key, value: parseValue(rest.join(" ")), project };
}
function writeOwnSetting(path, key, value) {
  const text = existsSync(path) ? readFileSync(path, "utf-8").replace(/^\uFEFF/, "") : "{}";
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (error) {
    return `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  const own = { ...settings[EXTENSION_NAME], [key]: value };
  if (!validateSettings.Check(own))
    return schemaProblems(own).join("; ");
  settings[EXTENSION_NAME] = own;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}
`);
  return;
}
var REFERENCE = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/;
function projectProblem(key, value) {
  if (key !== "token" || typeof value === "string" && REFERENCE.test(value))
    return;
  return `${EXTENSION_NAME}.token: a project file holds only a reference ($NAME or \${NAME}), never a token`;
}
function registerSettingsCommand(pi, describe) {
  pi.registerCommand(EXTENSION_NAME, {
    description: `Show the ${EXTENSION_NAME} settings, set one (set <key> <value> [--project]) or reload`,
    handler: async (args, ctx) => {
      const command = parseCommand(args);
      if (command.verb === "show")
        return ctx.ui.notify(describe(), "info");
      if (command.verb === "usage")
        return ctx.ui.notify(USAGE, "error");
      if (command.verb === "set") {
        if (command.project && !ctx.isProjectTrusted()) {
          return ctx.ui.notify(`${EXTENSION_NAME}: the project is not trusted; its settings are not written`, "error");
        }
        const refused = command.project ? projectProblem(command.key, command.value) : undefined;
        if (refused)
          return ctx.ui.notify(refused, "error");
        const path = command.project ? join(ctx.cwd, CONFIG_DIR_NAME, "settings.json") : join(getAgentDir(), "settings.json");
        const problem = writeOwnSetting(path, command.key, command.value);
        if (problem)
          return ctx.ui.notify(problem, "error");
      }
      await ctx.reload();
      return;
    }
  });
}

// extension/pi/index.ts
function reporter(ctx) {
  return (message) => {
    const text = message.startsWith(`${EXTENSION_NAME}.`) ? message : `${EXTENSION_NAME}: ${message}`;
    if (ctx.hasUI)
      ctx.ui.notify(text, "warning");
    else
      console.error(text);
  };
}
function createBusExtension(options = {}) {
  return (pi) => {
    if (announceInstance(pi.events).deferred())
      return;
    const env = options.env ?? process.env;
    const state = options.state ?? processState(env);
    const fetchFn = options.fetchFn ?? fetch;
    const client = createClient(fetchFn);
    let loaded = { kind: "absent" };
    let session;
    let toolless = false;
    pi.on("session_start", (_event, ctx) => {
      const report = reporter(ctx);
      loaded = loadConfig(pi.getSettings()[EXTENSION_NAME], state.env, env);
      if (loaded.kind === "invalid")
        for (const problem of loaded.problems)
          report(problem);
      if (loaded.kind !== "valid")
        return;
      toolless = pi.getAllTools().length === 0;
      if (toolless)
        return;
      const { config } = loaded;
      const host = createPiHost(pi, ctx, config, report);
      session = createBusSession({ config, client, fetchFn, sleep: options.sleep ?? abortableSleep, state, now: options.now ?? Date.now, host });
    });
    pi.on("context", createContextHandler({ consume: (ids) => session?.consume(ids), block: () => session?.block() }));
    pi.on("session_shutdown", () => session?.stop());
    answerCalls(pi.events, async (tool, args) => {
      if (!session)
        throw new BusError("unavailable", "the bus extension is not active");
      return session.call(tool, args);
    });
    registerSettingsCommand(pi, () => describeSettings(loaded, session?.status() ?? (toolless ? "inactive, this run has no tools (--no-tools)" : undefined)));
  };
}
var pi_default = createBusExtension();
export {
  createBusExtension,
  pi_default as default
};
