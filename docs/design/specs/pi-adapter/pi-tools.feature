Feature: pi adapter tools in the bus's own terms
  As a pi agent connected to the bus
  I want the messaging tools of my space under their bus names, with the space filled in
  So that I can message participants, use topics, see who is there and wait for replies

  # analysis.md §3. Names, descriptions and schemas come from GET /v1/tools; the server stays
  # the single source of each tool's text. The tool set is the ledger of analysis.md §3.3.

  Background:
    Given a bus with leader "lead" and members "worker-1" and "worker-2" in space "demo"
    And "worker-1" runs in a pi session with the extension active for space "demo"

  Rule: The extension registers the ledger's tools the server serves and the configuration selects

    Scenario: The default set
      Then the session has the tools bus_send_direct, bus_list_topics, bus_create_topic, bus_subscribe_topic, bus_unsubscribe_topic, bus_send_topic, bus_list_topic_subscribers, bus_close_topic, bus_list_participants, bus_space_overview and bus_wait
      And it has no bus_inbox_ack and no bus_inbox_read
      And it has no blackboard, space management, admin or spawn tool

    Scenario: The configuration narrows the set
      Given the configuration says tools ["bus_send_direct", "bus_wait"]
      When a pi session starts
      Then the session has exactly the bus tools bus_send_direct and bus_wait

    Scenario: A tool the server does not serve is not registered
      Given the server serves no bus_list_topic_subscribers
      When a pi session starts
      Then the session has no bus_list_topic_subscribers
      And every other tool of the default set is registered

    Scenario: Deferred exposure keeps the tools callable but undeclared
      Given the configuration says exposure "deferred"
      When a pi session starts
      Then no bus tool is declared to the model
      And another extension's tool can call bus_send_direct through ctx.executeTool

  Rule: The space is fixed by the configuration and never part of a schema

    Scenario: A direct message without a space
      When the model calls bus_send_direct {to: "worker-2", body: "schema ready"}
      Then the extension calls the server with {space: "demo", to: "worker-2", body: "schema ready"}
      And the result reads "Delivered to worker-2."

    Scenario: A space sent by the model is rejected
      When the model calls bus_send_topic {space: "other", topic: "dev", body: "hi"}
      Then the call fails with "invalid" and nothing is sent

    Scenario: A member's schemas have no critical flag
      Then the schemas of bus_send_direct and bus_send_topic have no property "critical"

    Scenario: A leader's schemas keep the critical flag
      Given the session is leader "lead"
      Then the schemas of bus_send_direct and bus_send_topic have the optional property "critical"

  Rule: Bus errors pass through unchanged

    Scenario: Messaging oneself
      When the model calls bus_send_direct {to: "worker-1", body: "x"}
      Then the result is the error "invalid: cannot send a direct message to yourself"
      And nothing is sent

    Scenario: A member sending to all
      When the model calls bus_send_topic {topic: "all", body: "x"}
      Then the result is an error "forbidden: only leaders may send to all"

  Rule: Every tool carries approval hints a permission extension can read

    Scenario Outline: Annotations per tool
      Then the tool "<tool>" has the annotations <annotations>

      Examples:
        | tool                        | annotations                                                       |
        | bus_list_topics             | readOnlyHint true                                                 |
        | bus_list_topic_subscribers  | readOnlyHint true                                                 |
        | bus_list_participants       | readOnlyHint true                                                 |
        | bus_space_overview          | readOnlyHint true                                                 |
        | bus_wait                    | readOnlyHint true                                                 |
        | bus_send_direct             | readOnlyHint false, destructiveHint false, openWorldHint true     |
        | bus_send_topic              | readOnlyHint false, destructiveHint false, openWorldHint true     |
        | bus_create_topic            | readOnlyHint false, destructiveHint false, openWorldHint true     |
        | bus_subscribe_topic         | readOnlyHint false, destructiveHint false, idempotentHint true    |
        | bus_unsubscribe_topic       | readOnlyHint false, destructiveHint false, idempotentHint true    |
        | bus_close_topic             | readOnlyHint false, destructiveHint true                          |

  Rule: bus_wait waits in the session's own ledger and ends early for any other entry

    # pi has no interruptible tool flag; the ledger ends the wait itself (analysis.md §3.4).

    Scenario: A matching entry ends the wait with its envelope
      Given the session holds the inbox stream
      When the model calls bus_wait {timeoutSeconds: 60, from: "lead"}
      And leader "lead" sends a direct message to "worker-1"
      Then bus_wait returns that entry as the envelope push delivery shows
      And the entry is never delivered into the session a second time
      And the entry counts as consumed

    Scenario: Another entry ends the wait early
      Given the session holds the inbox stream
      When the model calls bus_wait {timeoutSeconds: 60, from: "lead"}
      And member "worker-2" sends a direct message to "worker-1"
      Then bus_wait returns [] at once
      And the message of "worker-2" is steered into the session right after the tool result

    Scenario: A deferred entry does not end the wait
      Given the session holds the inbox stream
      When the model calls bus_wait {timeoutSeconds: 60, from: "lead"}
      And a topic "dev" that "worker-1" subscribed to is closed
      Then bus_wait keeps waiting

    Scenario: Timeout
      When the model calls bus_wait {timeoutSeconds: 5}
      And nothing arrives for 5 seconds
      Then bus_wait returns []

    Scenario: Without the stream the wait goes to the server
      Given another session holds the stream of "worker-1"
      When the model calls bus_wait {timeoutSeconds: 30}
      Then the extension calls the server's bus_wait
      And it returns what the server returned that this session has not handed over

    Scenario: The model never sees the cursor
      Then the schema of bus_wait has the properties timeoutSeconds, from and threadId and no property after
