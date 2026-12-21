# The engine runs in its own server process

Status: accepted
Related: ADR 0023 (db-worker data plane), ADR 0038 (engine core and desktop adapters), ADR 0058 (pnpm workspaces).

## Context

ADR 0058 made the engine a set of packages, but the Electron main process still composed and ran it: the
db-worker, the Workspace and checkout workers, agent drivers, terminals and the loopback MCP endpoints all lived
beside windows, the tray and the updater. A hang or a crash in the engine took the shell with it, the engine could
not run without Electron, and every engine dependency was an Electron main dependency. The window RPC was already a
versioned Effect RPC protocol over a serialized port, so the transport between windows and the engine did not
have to be invented, only moved off Electron IPC.

## Decision

1. **`apps/server` owns the engine.** The `watchtower-server` package holds what main used to compose: the
   db-worker and the Workspace/checkout workers, agent harnesses, terminals, the ledger, browser and orchestrator MCP
   endpoints and the lifecycle hub. `startServer` composes it; `bin.ts` is the process entry. It imports no
   Electron module (lint: `import-x/no-extraneous-dependencies` and the `no-restricted-paths` zones).
2. **One loopback endpoint.** The server listens on `127.0.0.1` (port 0 by default) and serves WebSocket
   connections on `/rpc` and `/capabilities`. A connection offers two subprotocols: `watchtower.rpc.v1`, then a
   token. The token decides the connection's role (`app`, `panel`, `beacon`, `host`), compared in constant time,
   and the role decides the RPC group it is served. Frames are the existing serialized RPC protocol
   (`port-protocol`), so client and server code is the same as over a MessagePort.
3. **The shell starts the server.** The desktop app launches `out/server/bin.js` with its own Electron binary and
   `ELECTRON_RUN_AS_NODE=1`, so no separate Node runtime ships. The bootstrap (data directory, app path, version,
   tokens) goes as one JSON line on stdin, never in the environment or arguments. The server answers with one
   `Listening` or `Fatal` line on stdout; the end of stdin is the shutdown signal, so the server cannot outlive a
   shell that dies. Run alone (`--data-dir`), it generates its tokens, prints them in the `Listening` line and holds a
   `server.lock` in the data directory.
4. **The shell is a host client.** It connects to `/rpc` with the host token (`ServerHostRpcGroup`: task lookups,
   update settings, scan requests, shutdown) and serves `/capabilities` (`HostCapabilityRpcGroup`): the secret
   cipher (safeStorage), file dialogs, reveal/open, and the Workspace browser session. A server without a host
   (standalone) fails those capabilities with `HostCapabilityError` and keeps running.
5. **Windows talk to both processes.** Each window group splits into a `Desktop*` part (windows, previews,
   updates, shell notices) served over the Electron MessagePort and a `Server*` part served over the WebSocket;
   `rpcRouteFor` in `@watchtower/shared/rpc/routing` is the one partition, and a test keeps the two halves equal to
   the full group. The preload bridge routes each request by tag, keeps interrupts on the request's route and
   answers keep-alives from the shell. Main hands the preload the server URL and the window's token in the `Ready`
   reply; the token never reaches the renderer. The renderer CSP allows `ws://127.0.0.1:*`.
6. **Separate logs.** The server writes `logs/operational.log` (echoed to stderr in development), the shell
   `logs/operational-shell.log`.
7. **Quit order.** The shell disposes window RPC and previews, asks the server to shut down (`host:shutdown`), then
   closes its stdin and waits for exit before killing it.

## Consequences

- An engine failure no longer takes down windows; the shell sees the host connection close and reports it.
- The engine can run headless (`pnpm server`) and be reached by any client holding a token.
- Every renderer call to the engine crosses a loopback socket instead of an in-process port; frames are the same
  size and count as before.
- A native capability the engine needs goes through `HostCapabilityRpcGroup`; the engine cannot call Electron.
- The packaged app ships `out/server` beside `out/main`; the server's native dependencies are unpacked as before.
