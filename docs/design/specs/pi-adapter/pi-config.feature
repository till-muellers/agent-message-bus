Feature: pi adapter settings like any pi extension's
  As a pi agent with the bus extension loaded
  I want the extension configured under its own key in pi's settings.json, with pi's layering, trust and secret syntax
  So that it behaves like every other pi extension and several agents on one machine never act under each other's names

  # analysis.md §2; harness cookbook recipe recipes/pi/plugin-config.md (pi 1.7.0).
  # The key "agent-message-bus" lives in <agent-dir>/settings.json and <cwd>/.pi/settings.json.
  # pi merges them (project over user, objects key by key, arrays replaced, untrusted project left out);
  # the extension reads pi.getSettings()["agent-message-bus"] in session_start.
  # AGENT_BUS_URL / AGENT_BUS_TOKEN are the lowest fallback.

  Background:
    Given a bus at "https://bus.example.org" with space "demo"
    And member "worker-1" in space "demo" with a valid token

  Rule: The agent directory's settings.json names the identity

    Scenario: A complete key activates the extension
      Given the agent directory's settings.json has "agent-message-bus" with serverUrl "https://bus.example.org", space "demo", name "worker-1" and the token of "worker-1"
      When a pi session starts
      Then the bus tools are active
      And the inbox stream is open as "worker-1"

    Scenario: The settings are read in session_start, not in the factory
      When pi loads the extension
      Then the extension does not call pi.getSettings() while loading
      And it reads the settings in every session_start

    Scenario: An agent directory moved with --agent-dir
      Given pi was started with --agent-dir pointing at the directory of "worker-1"
      When a pi session starts
      Then the extension acts with the "agent-message-bus" key of that directory's settings.json, not the one in ~/.pi/agent

    Scenario: Other keys of settings.json are left alone
      Given the agent directory's settings.json also holds pi's own keys and other extensions' keys
      When a pi session starts
      Then the extension reads only the "agent-message-bus" key

    Scenario: No key anywhere leaves the extension silent
      Given neither settings.json has an "agent-message-bus" key
      And AGENT_BUS_URL and AGENT_BUS_TOKEN are not set
      When a pi session starts
      Then no bus tool is registered
      And no inbox stream is opened
      And no warning is shown

    Scenario Outline: An invalid key deactivates the extension with a warning per problem
      Given the effective "agent-message-bus" key has <fault>
      When a pi session starts
      Then no bus tool is active and no inbox stream is opened
      And a warning names "<path>"
      And no warning contains a configured value
      And the extension does not throw

      Examples:
        | fault                   | path                       |
        | no space                | agent-message-bus.space    |
        | the unknown key "spcae" | agent-message-bus.spcae    |
        | exposure "everywhere"   | agent-message-bus.exposure |
        | tools "bus_wait"        | agent-message-bus.tools    |

    Scenario: Warnings without a UI go to stderr
      Given pi runs in print mode
      And the effective "agent-message-bus" key has no space
      When a pi session starts
      Then the warning is written to stderr

  Rule: pi layers the files; a trusted project overrides the user key by key

    Scenario: A project value wins, the other values stay
      Given the user settings say space "demo" and replyHints true under "agent-message-bus"
      And the project is trusted
      And the project settings say space "project-space" under "agent-message-bus"
      When a pi session starts
      Then the extension works in space "project-space"
      And replyHints is true

    Scenario: A project array replaces the user's array
      Given the user settings say tools ["bus_send_direct", "bus_wait"] under "agent-message-bus"
      And the project is trusted
      And the project settings say tools ["bus_wait"] under "agent-message-bus"
      When a pi session starts
      Then the session has exactly the bus tool bus_wait

    Scenario: An untrusted project is left out
      Given the project is not trusted
      And the project settings say serverUrl "https://elsewhere.example.org" under "agent-message-bus"
      When a pi session starts
      Then the extension connects to the user settings' serverUrl
      And the token is never sent to "https://elsewhere.example.org"

  Rule: The token is a literal or an environment reference, with AGENT_BUS_* as the last fallback

    Scenario: A literal token in the user settings
      Given the user settings say token "amb_m_example" under "agent-message-bus"
      When a pi session starts
      Then the extension uses "amb_m_example" as the token

    Scenario Outline: Environment references as in models.json
      Given the environment variable WORKER_1_BUS_TOKEN is "amb_m_example"
      And the user settings say token "<value>" under "agent-message-bus"
      When a pi session starts
      Then the extension uses "<token>" as the token

      Examples:
        | value                     | token             |
        | ${WORKER_1_BUS_TOKEN}     | amb_m_example     |
        | $WORKER_1_BUS_TOKEN       | amb_m_example     |
        | pre-${WORKER_1_BUS_TOKEN} | pre-amb_m_example |
        | amb_$$x                   | amb_$x            |

    Scenario: An unset variable deactivates the extension
      Given the user settings say token "${MISSING_BUS_TOKEN}" under "agent-message-bus"
      And MISSING_BUS_TOKEN is not set
      When a pi session starts
      Then the extension stays inactive with a warning naming MISSING_BUS_TOKEN

    Scenario: A command value is refused
      Given the user settings say token "!print-bus-token" under "agent-message-bus"
      When a pi session starts
      Then no command runs
      And the extension stays inactive with a warning that "!command" values are not supported

    Scenario: The environment is the fallback when no file sets the token
      Given the user settings set serverUrl, space and name but no token under "agent-message-bus"
      And AGENT_BUS_TOKEN was set when pi started
      When a pi session starts
      Then the extension uses the value of AGENT_BUS_TOKEN as the token

    Scenario: A configured token beats the environment
      Given the user settings say token "amb_m_from_file" under "agent-message-bus"
      And AGENT_BUS_TOKEN was set to "amb_m_from_env" when pi started
      When a pi session starts
      Then the extension uses "amb_m_from_file" as the token

    Scenario: The fallback variables do not reach the agent's commands
      Given AGENT_BUS_URL and AGENT_BUS_TOKEN were set when pi started
      When the agent runs a shell command
      Then the command's environment has neither AGENT_BUS_URL nor AGENT_BUS_TOKEN

    Scenario: The token never leaves memory
      Given an active session
      Then the resolved token appears in no session entry, no context block, no warning, no log line and no pi.events payload

  Rule: The config command changes the key and reloads, also where /reload does not reach pi

    Scenario: Show the settings
      When the user runs /agent-message-bus
      Then it shows the effective settings and the connection state
      And the token only as "<set>" or "<unset>"

    Scenario: Set a value in the user settings
      Given the user settings.json holds other keys besides "agent-message-bus"
      When the user runs /agent-message-bus set replyHints false
      Then only "agent-message-bus".replyHints changes in the user settings.json
      And every other key of the file is kept
      And pi reloads and the next session_start reads replyHints false

    Scenario: An invalid value is not written
      When the user runs /agent-message-bus set exposure everywhere
      Then the command reports "agent-message-bus.exposure"
      And settings.json is unchanged
      And pi does not reload

    Scenario: A project write needs trust
      Given the project is not trusted
      When the user runs /agent-message-bus set space other --project
      Then the command refuses to write the project settings

    Scenario: Reload in RPC mode
      Given pi runs in RPC mode under Orca
      And the user edited the "agent-message-bus" key by hand
      When the user runs /agent-message-bus reload
      Then pi reloads and the next session_start reads the edited key

  Rule: The bus must confirm the configured identity before anything is active

    Scenario: A token of another agent is refused
      Given the settings say name "worker-1"
      And the token belongs to member "worker-2"
      When a pi session starts
      Then the extension stays inactive with a notice naming "worker-1" and "worker-2"

    Scenario: A space the identity is not in is refused
      Given the settings say space "other"
      When a pi session starts
      Then the extension stays inactive with a notice naming the space "other"

    Scenario: A rejected token is refused
      Given the token was revoked
      When a pi session starts
      Then the extension stays inactive with the notice "token rejected"

    Scenario: A server older than the core's minimum protocol is refused
      Given the server reports no Agent-Bus-Protocol header
      When a pi session starts
      Then the extension stays inactive with the core's "too old" notice

    Scenario: An unreachable server is retried
      Given the server does not answer
      When a pi session starts
      Then the bus tools stay inactive
      And the start is retried after 1 s, doubling up to 30 s, until the server answers or the session ends
