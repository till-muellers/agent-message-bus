Feature: pi adapter identity from the agent directory
  As a pi agent with the bus extension loaded
  I want my bus identity to come from my own agent directory
  So that several agents on one machine share one copy of the extension and never act under each other's names

  # analysis.md §2. The settings file is <agent-dir>/agent-message-bus.json, where <agent-dir> is
  # getAgentDir() read at session_start (pi-dist:config.js:513-523; --agent-dir sets
  # PI_CODING_AGENT_DIR after modules load, so a value read at load would be wrong).

  Background:
    Given a bus at "https://bus.example.org" with space "demo"
    And member "worker-1" in space "demo" whose token is stored in the Windows Credential Manager as "agent-message-bus/worker-1"

  Rule: The settings file of the agent directory names the identity, never the token

    Scenario: A complete settings file activates the extension
      Given the agent directory holds agent-message-bus.json with serverUrl "https://bus.example.org", space "demo", name "worker-1" and token "vault:agent-message-bus/worker-1"
      When a pi session starts
      Then the extension reads the token from the credential "agent-message-bus/worker-1"
      And the bus tools are active
      And the inbox stream is open as "worker-1"

    Scenario: The agent directory is read at session start, not at load
      Given pi was started with --agent-dir pointing at the directory of "worker-1"
      When a pi session starts
      Then the extension reads the settings file of that directory, not the one in ~/.pi/agent

    Scenario: No settings file leaves the extension silent
      Given the agent directory holds no agent-message-bus.json
      When a pi session starts
      Then no bus tool is registered
      And no inbox stream is opened
      And no notice is shown

    Scenario Outline: An invalid settings file deactivates the extension with one notice
      Given the agent directory holds agent-message-bus.json with <fault>
      When a pi session starts
      Then no bus tool is active and no inbox stream is opened
      And one notice names the file and the key "<key>"
      And the notice contains no token

      Examples:
        | fault                          | key       |
        | no serverUrl                   | serverUrl |
        | the unknown key "spcae"        | spcae     |
        | token "amb_m_3f2a…"            | token     |
        | exposure "everywhere"          | exposure  |

  Rule: The token comes from a vault entry or a file, read once per session start

    Scenario: A file source is resolved against the agent directory
      Given the settings say token "file:bus-token"
      And the agent directory holds a file "bus-token" with the token and a trailing newline
      When a pi session starts
      Then the extension uses the trimmed file content as the token

    Scenario: A file readable by others is refused on POSIX
      Given the settings say token "file:bus-token"
      And "bus-token" is readable by group or others
      When a pi session starts on Linux or macOS
      Then the extension stays inactive with a notice naming the file and its mode

    Scenario: A missing vault entry deactivates the extension
      Given the settings say token "vault:agent-message-bus/nobody"
      And the credential store has no such entry
      When a pi session starts
      Then the extension stays inactive with a notice naming "vault:agent-message-bus/nobody"

    Scenario: vault is Windows-only in the first version
      Given the settings say token "vault:agent-message-bus/worker-1"
      When a pi session starts on Linux
      Then the extension stays inactive with the notice "vault not supported on linux"

    Scenario: The token never leaves memory
      Given an active session
      Then the token appears in no session entry, no context block, no notice, no log line and no pi.events payload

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
