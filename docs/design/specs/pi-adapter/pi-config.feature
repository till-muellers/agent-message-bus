Feature: pi adapter configuration like any pi extension
  As a pi agent with the bus extension loaded
  I want the extension configured through pi's own config locations, layering and value syntax
  So that it behaves like every other pi extension and several agents on one machine never act under each other's names

  # analysis.md §2. Files: <agent-dir>/agent-message-bus.json (getAgentDir() read at session_start)
  # and <cwd>/.pi/agent-message-bus.json (only in a trusted project), project keys over agent-directory
  # keys, then AGENT_BUS_URL / AGENT_BUS_TOKEN as the lowest fallback. Convention: pi-docs extensions.md
  # (ctx.cwd, ctx.isProjectTrusted) and examples/extensions/preset.ts; value syntax: pi-docs models.md.

  Background:
    Given a bus at "https://bus.example.org" with space "demo"
    And member "worker-1" in space "demo" with a valid token

  Rule: The agent directory's config file names the identity

    Scenario: A complete agent-directory file activates the extension
      Given the agent directory holds agent-message-bus.json with serverUrl "https://bus.example.org", space "demo", name "worker-1" and the token of "worker-1"
      When a pi session starts
      Then the bus tools are active
      And the inbox stream is open as "worker-1"

    Scenario: The agent directory is read at session start, not at load
      Given pi was started with --agent-dir pointing at the directory of "worker-1"
      When a pi session starts
      Then the extension reads agent-message-bus.json of that directory, not the one in ~/.pi/agent

    Scenario: A changed file takes effect on reload
      Given an active session as "worker-1"
      When the file's replyHints changes to false and the user runs /reload
      Then the reloaded session's envelopes end after the body

    Scenario: No config anywhere leaves the extension silent
      Given neither the agent directory nor the project holds agent-message-bus.json
      And AGENT_BUS_URL and AGENT_BUS_TOKEN are not set
      When a pi session starts
      Then no bus tool is registered
      And no inbox stream is opened
      And no notice is shown

    Scenario Outline: An invalid configuration deactivates the extension with one notice
      Given the merged configuration has <fault>
      When a pi session starts
      Then no bus tool is active and no inbox stream is opened
      And one notice names the key "<key>"
      And the notice contains no value of the configuration

      Examples:
        | fault                   | key       |
        | no space                | space     |
        | the unknown key "spcae" | spcae     |
        | exposure "everywhere"   | exposure  |

    Scenario: Invalid JSON names the file
      Given the agent directory's agent-message-bus.json is not valid JSON
      When a pi session starts
      Then the extension stays inactive with one notice naming that file

  Rule: A trusted project's config file overrides the agent directory key by key

    Scenario: A project key wins, the other keys stay
      Given the agent directory's file says space "demo" and replyHints true
      And the project is trusted
      And <cwd>/.pi/agent-message-bus.json says space "project-space"
      When a pi session starts
      Then the extension works in space "project-space"
      And replyHints is true

    Scenario: A project array replaces the user's array
      Given the agent directory's file says tools ["bus_send_direct", "bus_wait"]
      And the project is trusted
      And the project file says tools ["bus_wait"]
      When a pi session starts
      Then the session has exactly the bus tool bus_wait

    Scenario: An untrusted project's file is ignored
      Given the project is not trusted
      And <cwd>/.pi/agent-message-bus.json says serverUrl "https://elsewhere.example.org"
      When a pi session starts
      Then the extension connects to the serverUrl of the agent directory's file
      And the token is never sent to "https://elsewhere.example.org"

  Rule: The token is a config value in pi's syntax, with the environment as the last fallback

    Scenario: A literal token
      Given the agent directory's file says token "amb_m_example"
      When a pi session starts
      Then the extension uses "amb_m_example" as the token

    Scenario Outline: Environment interpolation as in models.json
      Given the environment variable WORKER_1_BUS_TOKEN is "amb_m_example"
      And the agent directory's file says token "<value>"
      When a pi session starts
      Then the extension uses "<token>" as the token

      Examples:
        | value                   | token               |
        | ${WORKER_1_BUS_TOKEN}   | amb_m_example       |
        | $WORKER_1_BUS_TOKEN     | amb_m_example       |
        | pre-${WORKER_1_BUS_TOKEN} | pre-amb_m_example |
        | amb_$$x                 | amb_$x              |

    Scenario: A command value as in models.json
      Given the agent directory's file says token "!print-bus-token worker-1"
      And the command prints "amb_m_example" and a newline
      When a pi session starts twice in the same process
      Then the extension uses "amb_m_example" as the token
      And the command ran once

    Scenario: A missing variable deactivates the extension
      Given the agent directory's file says token "${MISSING_BUS_TOKEN}"
      And MISSING_BUS_TOKEN is not set
      When a pi session starts
      Then the extension stays inactive with a notice naming MISSING_BUS_TOKEN

    Scenario: A failing command deactivates the extension
      Given the agent directory's file says token "!false"
      When a pi session starts
      Then the extension stays inactive with a notice that the token command failed
      And the notice contains neither the command's output nor a token

    Scenario: The environment is the fallback when no file sets the token
      Given the agent directory's file sets serverUrl, space and name but no token
      And AGENT_BUS_TOKEN was set when pi started
      When a pi session starts
      Then the extension uses the value of AGENT_BUS_TOKEN as the token

    Scenario: A file's token beats the environment
      Given the agent directory's file says token "amb_m_from_file"
      And AGENT_BUS_TOKEN was set to "amb_m_from_env" when pi started
      When a pi session starts
      Then the extension uses "amb_m_from_file" as the token

    Scenario: The fallback variables do not reach the agent's commands
      Given AGENT_BUS_URL and AGENT_BUS_TOKEN were set when pi started
      When the agent runs a shell command
      Then the command's environment has neither AGENT_BUS_URL nor AGENT_BUS_TOKEN

    Scenario: The token never leaves memory
      Given an active session
      Then the resolved token appears in no session entry, no context block, no notice, no log line and no pi.events payload

  Rule: The bus must confirm the configured identity before anything is active

    Scenario: A token of another agent is refused
      Given the configuration says name "worker-1"
      And the token belongs to member "worker-2"
      When a pi session starts
      Then the extension stays inactive with a notice naming "worker-1" and "worker-2"

    Scenario: A space the identity is not in is refused
      Given the configuration says space "other"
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
