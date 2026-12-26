# Changelog

## [0.8.0]

- The package is one bundled file, `dist/index.js`, built from this folder and the client library it shares with the repository's other bus clients. Tools, settings, command, channels and behaviour are those of 0.7.1.
- It has its own version and release: the tag `pi-v<version>` no longer needs a server release.

## [0.7.1]

- A run without tools (`--no-tools`, as Orca starts a bot's nightly tidy-up) stays off the bus: it opens no stream and so no longer takes the agent's inbox from the session that can answer; companion calls are refused as while inactive.

## [0.7.0]

- With `exposure: deferred` the context block names no tool the model cannot see: it keeps who the agent is on the bus and that bus entries start a turn, drops the lines about `bus_wait` and the bus tools, and leaves out the server guide (which is then not loaded) whatever `guide` says.

## [0.6.0]

- First version of the pi package: the messaging tools of one space, the inbox delivered into the session, acks after consumption, the `/agent-message-bus` settings command and the `agent-bus:*` channels for companion extensions.
