# A command line client for a standalone server

Status: accepted
Related: ADR 0012 (local data boundary), ADR 0057 (naming an agent for a new chat), ADR 0058 (pnpm workspaces),
ADR 0060 (standalone server process).

## Context

The server can run without the desktop app (ADR 0060), but nothing could use it there: its tokens were only printed on
its own stdout, and every client was a window. A machine without a screen, such as a home server or a rented one, had
no way to start a chat, see what an agent needs or answer it.

## Decision

1. **`apps/cli` is one more client.** The `watchtower` command calls the same Workspace RPC as the windows, over the
   same loopback WebSocket. It owns no chat logic and imports only shared contracts (lint: `no-restricted-paths`). The
   rules it shares with the desktop, such as which approval options may be offered, live in `packages/shared`.
2. **A standalone server publishes its endpoint.** It writes `server.json` (port, process id, app token) in its data
   directory, readable only by its owner, and removes it when it stops. A server started by the desktop app writes
   none. A client that cannot connect with a leftover file reports that no server is running.
3. **The same data as the desktop app.** The command uses the desktop app's data directory unless told otherwise, so
   chats started in one appear in the other. `server.lock` still allows one server at a time.
4. **The answer is the output.** The agent's text goes to stdout; tool calls, hints and errors go to stderr. `--json`
   prints one object per line. Control characters in agent text are removed before they reach a terminal.
5. **Approvals are never implied.** A new chat asks for approval unless `--access` says otherwise. At a terminal the
   command shows the request and waits for a choice. Elsewhere it exits with code 3 and leaves the agent waiting.
   `approve` allows one action, once, and refuses when that would mean choosing between several requests or a wider
   grant.
6. **Leaving is not stopping.** Interrupting `run` or `watch` only stops following. `stop` stops the agent.

Exit codes: 1 failure, 3 the agent needs an answer, 4 no server is running.

## Consequences

- While a standalone server runs, any process of the same user can read its token and act as the app. Such a process can
  already read the data directory and run the agents itself.
- The desktop app and `watchtower serve` cannot share a data directory at the same time, and the command cannot reach a
  server that the desktop app started.
- The server still listens on loopback only. Reaching another machine needs a separate decision.
- The command runs from the repository. It is not part of the installers.
