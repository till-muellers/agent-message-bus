Feature: pi adapter channels for companion extensions
  As the author of another pi extension in the same session (for example a team's role-play extension)
  I want to observe bus activity and call bus tools with the session's identity
  So that I can build my own vocabulary and rules on the bus without holding the token

  # analysis.md §5 and §6. pi.events is the in-process event bus of one session's extensions
  # (pi-docs:extensions.md "pi.events"). ctx.executeTool exists only inside a tool's execute,
  # so a companion acting in session_shutdown, agent_end or before_agent_start uses agent-bus:call.

  Background:
    Given a bus with members "worker-1" and "worker-2" in space "demo"
    And "worker-1" runs in a pi session with the extension active
    And a companion extension is loaded in the same session

  Rule: Bus activity is published on pi.events

    Scenario: Each handed-over entry is published
      When "worker-2" sends a direct message to "worker-1"
      Then agent-bus:entry publishes the entry and the delivery mode "steer"

    Scenario: Connection changes are published
      When the inbox stream opens
      Then agent-bus:connection publishes state "connected" with agent "worker-1" and space "demo"

    Scenario: A failing listener does not stop delivery
      Given a companion's agent-bus:entry listener throws
      When "worker-2" sends a direct message to "worker-1"
      Then the entry is still delivered into the session

    Scenario: No payload carries the token
      Then no agent-bus:* payload contains the token

  Rule: Two loaded copies: the first one runs

    Scenario: A second copy defers
      Given two copies of the extension are loaded in the session
      Then only the copy that loaded first registers tools and opens the stream

  Rule: agent-bus:call runs a bus tool with the session's identity

    Scenario: A companion subscribes outside a tool call
      When the companion emits agent-bus:call {tool: "bus_subscribe_topic", args: {topic: "dev"}}
      Then the extension calls the server with {space: "demo", topic: "dev"} and the session's token
      And the call's promise resolves with the server's result

    Scenario: A tool the model does not have is still callable
      Given the configuration says tools ["bus_wait"]
      When the companion emits agent-bus:call {tool: "bus_unsubscribe_topic", args: {topic: "dev"}}
      Then the call succeeds

    Scenario: Only ledger tools are callable
      When the companion emits agent-bus:call {tool: "bus_revoke_member", args: {name: "worker-2"}}
      Then the call's promise rejects with "unavailable"
      And nothing is sent to the server

    Scenario: An inactive extension rejects calls
      Given the extension is inactive because no configuration exists
      When the companion emits agent-bus:call {tool: "bus_send_direct", args: {to: "worker-2", body: "x"}}
      Then the call's promise rejects with "unavailable"

    Scenario: A companion can still call during session shutdown
      Given the companion's session_shutdown handler runs after the extension's
      When pi ends the session with reason "quit"
      And the companion emits agent-bus:call {tool: "bus_unsubscribe_topic", args: {topic: "dev"}} in its handler
      Then the call succeeds although the inbox stream is already closed

  Rule: Wrapping the bus tools in a companion's own tools

    Scenario: A companion tool calls a deferred bus tool
      Given the configuration says exposure "deferred"
      And the companion registers a tool of its own
      When the model calls the companion's tool
      And the companion's execute calls ctx.executeTool("bus_send_direct", {to: "worker-2", body: "hello"})
      Then the message is sent as "worker-1" in space "demo"
      And the model's tool list shows the companion's tool and no bus tool
