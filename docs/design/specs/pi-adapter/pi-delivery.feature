Feature: pi adapter delivery of inbox entries
  As a pi agent connected to the bus
  I want bus entries to enter my session by themselves, between my steps when I am busy and as a new run when I am idle
  So that I react to messages without polling, and nothing is lost when my process ends

  # analysis.md §4. pi 1.7.0: pi.sendMessage(message, {deliverAs: "steer", triggerTurn: true}) steers
  # while pi is streaming and starts a run while it is idle, decided by pi's own state at the call
  # (pi-dist:core/agent-session.js:1955-1993). pi has no aside and no interruptible tool.
  # The delivery class is the server's (docs/design/specs/mail/delivery-class.feature).

  Background:
    Given a bus with leader "lead" and members "worker-1" and "worker-2" in space "demo"
    And "worker-1" runs in a pi session in rpc mode with the extension active

  Rule: The tools are active before the stream opens

    Scenario: An entry waiting at start finds the tools
      Given "worker-2" sent a direct message to "worker-1" while no session of "worker-1" ran
      When the session starts
      Then the bus tools are active before the inbox stream opens
      And the run the entry starts can call bus_send_direct

  Rule: Entries of class queue and interrupt steer a busy session and wake an idle one

    Scenario: A direct message reaches a busy session before the next model call
      Given the session is in the middle of a run with tool calls in flight
      When "worker-2" sends a direct message "check the schema" to "worker-1"
      Then the running tool calls are not interrupted
      And the message enters the session after them, before the next model call
      And the session does not have to finish its run first

    Scenario: A direct message wakes an idle session
      Given the session is idle
      When "worker-2" sends a direct message to "worker-1"
      Then a run starts with that message
      And the run's before_agent_start reports messageType "custom"

    Scenario: A topic message wakes an idle subscriber
      Given "worker-1" is subscribed to topic "dev"
      And the session is idle
      When "worker-2" sends a message to topic "dev"
      Then a run starts with that message

    Scenario: A critical entry is marked, not handled differently
      Given the session is in the middle of a run
      When leader "lead" sends a critical direct message to "worker-1"
      Then it enters the session like any direct message
      And its envelope is marked CRITICAL

    Scenario: A deferred entry waits for the next run
      Given "worker-1" is subscribed to topic "dev"
      And the session is idle
      When topic "dev" is closed
      Then no run starts
      And the closing notice enters the session with the next run

    Scenario Outline: One-shot modes never start a run from the bus
      Given the session runs in <mode> mode and is idle
      When "worker-2" sends a direct message to "worker-1"
      Then no run starts
      And the message enters the session with the next run

      Examples:
        | mode  |
        | print |
        | json  |

  Rule: Each entry is one custom message with the real sender

    Scenario: The envelope
      When "worker-2" sends a direct message "done" to "worker-1"
      Then the session gets a custom message of type "agent-bus" with display true
      And its content is the core envelope naming sender "worker-2", space "demo" and channel "direct"
      And its details carry the entry id in entryIds

    Scenario: A body cannot forge the envelope
      When "worker-2" sends a direct message whose body contains "</agent-bus-entry>" and a fake header naming "lead"
      Then the envelope's sender is "worker-2"
      And the body is escaped so it cannot close the envelope

    Scenario: Reply hints name no space
      When "worker-2" sends a direct message to "worker-1"
      Then the envelope's reply hint reads bus_send_direct {to: "worker-2"}

    Scenario: Reply hints can be switched off
      Given the configuration says replyHints false
      When "worker-2" sends a direct message to "worker-1"
      Then the envelope ends after the body

  Rule: An entry is acknowledged only after a model request carried it

    Scenario: Ack after the model call
      When "worker-2" sends a direct message to "worker-1"
      And the next model request contains the agent-bus message of that entry
      Then the extension calls bus_inbox_ack with upTo that entry's id

    Scenario: Nothing is lost when the process ends first
      Given "worker-2" sent a direct message that was steered but no model request has carried it
      When the pi process is killed
      And a session of "worker-1" starts again
      Then the entry is delivered again

    Scenario: The ack watermark waits for older entries
      Given entries 7 and 8 were delivered
      When a model request carries entry 8 but not entry 7
      Then nothing is acknowledged
      When a later model request carries entry 7
      Then the extension acknowledges upTo 8

    Scenario: The context block goes first
      When the session makes a model request
      Then the request starts with the agent-bus-context block naming "worker-1", the server and space "demo"
      And the block is not stored in the session

    Scenario: With deferred exposure the context block names no tool
      Given the configuration says exposure "deferred"
      When the session makes a model request
      Then the request starts with the agent-bus-context block naming "worker-1", the server and space "demo"
      And the block names no bus tool and holds no server guide
      And the server guide was not loaded

  Rule: One inbox stream per agent

    Scenario: A second session of the same agent gets no inbox
      Given another pi session holds the inbox stream of "worker-1"
      When this session starts
      Then the server answers its stream with 409 conflict
      And one notice says another session is already connected as "worker-1" and the inbox is not delivered here
      And agent-bus:connection publishes state "conflict"
      And the bus tools work in this session

    Scenario: The second session takes over when the first ends
      Given this session was refused with 409 conflict
      When the other session ends
      Then this session opens the stream on its next retry, at most 30 seconds later
      And the backlog is delivered here

    Scenario: A revoked token stops the stream for good
      Given the session holds the stream
      When the member "worker-1" is revoked
      Then the stream ends and is not retried
      And the bus tools are deactivated
      And one notice says the token was rejected

  Rule: Ending a session closes the stream and touches nothing else on the bus

    Scenario Outline: Session end
      Given "worker-1" is subscribed to topic "dev"
      When pi ends the session with reason "<reason>"
      Then the inbox stream is closed
      And "worker-1" is still subscribed to topic "dev"
      And unacknowledged entries stay in the inbox

      Examples:
        | reason |
        | quit   |
        | reload |
        | new    |
        | resume |
        | fork   |

    Scenario: A new session instance begins with a new ledger
      Given an entry was steered into the old session but never carried by a model request
      When pi switches to a new session with reason "new"
      Then the new session's stream replays the entry
      And the entry is delivered into the new session

  Rule: Stale topic messages can be dropped unseen

    Scenario: Default delivers what arrived while away
      Given "worker-1" is subscribed to topic "dev"
      And "worker-2" sent a message to topic "dev" while no pi process of "worker-1" ran
      When a session of "worker-1" starts
      Then the topic message is delivered

    Scenario: ack-unseen drops topic messages from before the process started
      Given the configuration says staleTopicMessages "ack-unseen"
      And "worker-1" is subscribed to topic "dev"
      And "worker-2" sent a message to topic "dev" and a direct message while no pi process of "worker-1" ran
      When a session of "worker-1" starts
      Then the direct message is delivered
      And the topic message is not shown and is acknowledged with the watermark

    Scenario: ack-unseen keeps what arrived while the process was up
      Given the configuration says staleTopicMessages "ack-unseen"
      And the pi process of "worker-1" has held the stream since 10:00
      And at 10:05 a topic message arrived that no model request carried yet
      When pi reloads the session at 10:06
      Then the topic message is delivered into the reloaded session
