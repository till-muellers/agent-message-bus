/**
 * What a build of the pi package registers in pi, so that two builds can be compared. Run directly, it records the
 * baselines of a released package that `parity.test.ts` compares the bundle with; an intended change records new ones:
 *
 *   bun tests/pi/parity.ts <entry of the released package> <its tag>
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeBus, fakeEvents, liveStream } from "../fakes.ts";
import type { RemoteTool } from "../../extension/client/bus/client.ts";
import type { JsonSchema } from "../../extension/client/bus/json-schema.ts";

/** By baseline: the settings that change what is registered, and the agent's role, on which the schemas depend. */
export const SCENARIOS = {
	direct: { exposure: "direct", role: "member" },
	deferred: { exposure: "deferred", role: "member" },
	leader: { exposure: "direct", role: "leader" },
} as const;
export type Scenario = keyof typeof SCENARIOS;

export const baselinePath = (scenario: Scenario): string => join(import.meta.dir, "..", "fixtures", "pi-parity", `${scenario}.json`);

export interface Registrations {
	/** The events subscribed to with `pi.on` and the channels subscribed to with `pi.events.on`, in order. */
	handlers: string[];
	channels: string[];
	commands: Record<string, unknown>;
	tools: Record<string, unknown>;
	notices: string[];
}

const string = (description: string): JsonSchema => ({ type: "string", description });
const NAMES = ["send_direct", "list_topics", "create_topic", "subscribe_topic", "unsubscribe_topic", "send_topic", "list_topic_subscribers", "close_topic", "list_participants", "space_overview"];

/** A server's tools, one that the package leaves out included; the package takes their texts and schemas over. */
const SERVED: RemoteTool[] = [
	...NAMES.map(name => ({
		name: `bus_${name}`,
		description: `What bus_${name} does.`,
		inputSchema: {
			type: "object",
			properties: { body: string("Message body."), critical: { type: "boolean", description: "Leaders only." }, space: string("Space name."), to: string("Recipient.") },
			required: ["space", "to", "body"],
			additionalProperties: false,
		},
	})),
	{ name: "bus_revoke_member", description: "Revokes.", inputSchema: { type: "object", properties: {} } },
	{
		name: "bus_wait",
		description: "The server's wait.",
		inputSchema: {
			type: "object",
			properties: { after: { type: "integer" }, from: string("Sender."), threadId: { type: "integer" }, timeoutSeconds: { type: "integer", description: "Seconds." } },
			required: [],
			additionalProperties: false,
		},
	},
];

/** What crosses to the model or to pi as data; functions only by their presence. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, inner: unknown) => (typeof inner === "function" ? "[function]" : inner)));

type Handler = (event: object, context: object) => unknown;

/** A stand-in for pi that records; anything else the package touches throws. */
function recordingPi(settings: object) {
	const seen: Registrations = { handlers: [], channels: [], commands: {}, tools: {}, notices: [] };
	const handlers: [string, Handler][] = [];
	const events = fakeEvents();
	const known: Record<string, unknown> = {
		on: (event: string, handler: Handler) => {
			seen.handlers.push(event);
			handlers.push([event, handler]);
		},
		events: {
			emit: events.emit,
			on: (channel: string, handler: (data: unknown) => void) => {
				seen.channels.push(channel);
				return events.on(channel, handler);
			},
		},
		getSettings: () => settings,
		getAllTools: () => [{ name: "read" }],
		registerCommand: (name: string, command: object) => void (seen.commands[name] = plain(command)),
		registerTool: (tool: { name: string }) => void (seen.tools[tool.name] = plain(tool)),
	};
	const pi = new Proxy(known, {
		get: (target, key) => {
			if (key in target) return target[String(key)];
			throw new Error(`the package uses pi.${String(key)}, which parity.ts does not offer`);
		},
	});
	const context = { cwd: ".", hasUI: true, mode: "rpc", isIdle: () => true, ui: { notify: (message: string) => seen.notices.push(message) } };
	const fire = async (type: string) => {
		for (const [event, handler] of handlers) if (event === type) await handler({ type }, context);
	};
	return { pi, seen, fire };
}

export async function registrations(entry: string, scenario: Scenario): Promise<Registrations> {
	const { exposure, role } = SCENARIOS[scenario];
	const stream = liveStream();
	const bus = fakeBus({
		list: SERVED,
		streams: [stream.response],
		tools: { bus_whoami: () => Response.json({ result: { kind: role, name: "worker-1", space: "demo", spaces: [{ name: "demo", role }] } }) },
	});
	// Over HTTP, because an entry loaded from a file takes no fetch of ours.
	const http = Bun.serve({
		port: 0,
		fetch: async request =>
			bus.fetchFn(request.url, { method: request.method, headers: { Authorization: request.headers.get("Authorization") ?? "" }, body: await request.text() }),
	});
	const { pi, seen, fire } = recordingPi({ "agent-message-bus": { serverUrl: http.url.origin, space: "demo", name: "worker-1", token: "amb_m_example", exposure } });
	try {
		// The entry is a path given at run time.
		const { default: extension } = (await import(pathToFileURL(resolve(entry)).href)) as { default(pi: object): void };
		extension(pi);
		await fire("session_start");
		// The stream opens after the tools were registered.
		await stream.opened;
		return structuredClone(seen);
	} finally {
		await fire("session_shutdown");
		await http.stop(true);
	}
}

if (import.meta.main) {
	const [entry, tag] = process.argv.slice(2);
	if (!entry || !tag) throw new Error("usage: bun tests/pi/parity.ts <entry> <tag>");
	for (const scenario of Object.keys(SCENARIOS) as Scenario[]) {
		await Bun.write(baselinePath(scenario), `${JSON.stringify({ tag, registers: await registrations(entry, scenario) }, null, "\t")}\n`);
	}
}
