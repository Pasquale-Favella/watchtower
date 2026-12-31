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
   endpoints and the lifecycle hub. `server-runtime.ts` composes its layers, `startServer` runs its lifecycle (endpoint,
   boot, shutdown) and `bin.ts` is the process entry. It imports no
   Electron module (lint: `import-x/no-extraneous-dependencies` and the `no-restricted-paths` zones).
2. **One loopback endpoint.** The server listens on `127.0.0.1` (port 0 by default) and serves WebSocket
   connections on `/rpc` and `/capabilities`. A connection offers two subprotocols: `watchtower.rpc.v1`, then a
   token. The token decides the connection's role (`app`, `panel`, `beacon`, `host`), compared in constant time,
   and the role decides the RPC group it is served. Frames are the existing serialized RPC protocol
   (`port-protocol`), so client and server code is the same as over a MessagePort.
3. **The shell starts the server.** The desktop app launches `out/server/bin.js` with its own Electron binary and
   `ELECTRON_RUN_AS_NODE=1`, so no separate Node runtime ships. The bootstrap (data directory, app path, version,
   tokens) goes as one JSON line on stdin, never in the environment or arguments. The server answers on
   stdout with a `Listening` line, or a `Fatal` line whose code the shell turns into a fixed text; the end of stdin is the shutdown signal, so the server cannot outlive a
   shell that dies. Run alone (`--data-dir`), it generates its tokens, prints them in the `Listening` line, publishes the
   app token in `server.json` (ADR 0067) and holds a `server.lock` in the data directory.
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
8. **The shell supervises the server.** `ServerSupervisor` runs it on the shared `SupervisedRpcWorker`: a generation is
   one process and the shell's two connections to it. When the process exits or a connection drops, the generation is
   closed and a new one starts after the shared crash backoff (1 s doubling to 30 s, jittered), with the same tokens and
   a new port. Windows get no endpoint meanwhile and retry; the shell subscribes again to the update setting and
   publishes its update status again. A server that reported `Fatal`, or a replacement that does not start, ends the
   app with a message instead of being retried.
9. **The window opens first.** The shell registers its RPC endpoint and creates the application window before it launches
   the server, so the page loads while the server starts. A window's connect request is held, not refused, until the
   first generation is attached; the preload's 10 s timeout bounds the wait, and only then does the window report a lost
   connection and retry. After that first generation a request is answered at once, with or without an endpoint. The
   tray, the orb and hide-on-close start with the first generation and take over a window that is already on screen.
   Until then a second launch focuses the window (or opens it again), closing it leaves the app starting, and the app
   then stays in the tray or quits as the user's preference says. A quit interrupts the start and stops the server. A
   server that cannot start shows its message over the window and ends the app.
10. **Agents warm up after the first screen.** The agent processes the server starts on its own, the connection
    inspections and the first harness probes, wait 5 s. Whatever the user asks for in that time (a model picker, a Run,
    a provider refresh) starts at once.
11. **Libraries read at startup are bundled.** The MCP and ACP SDKs, `yaml`, `jszip` and `electron-updater` are part
    of the bundles, because reading them as separate files delayed the first window. They stay in the manifests'
    `dependencies`, so the packaged app still carries their packages and licences. Native modules, the Claude Agent
    SDK and the ACP agents, which run as their own processes, stay external.

## Consequences

- The window can be on screen while the server is not running. The splash covers that time.
- The provider status in Settings reads as checking for the first seconds after a launch.
- An engine crash no longer takes down windows: they reconnect to the restarted server. Work that was running in it
  (agent runs, terminals) ends with it.
- The engine can run headless (`pnpm server`) and be reached by any client holding a token.
- Every renderer call to the engine crosses a loopback socket instead of an in-process port; frames are the same
  size and count as before.
- A native capability the engine needs goes through `HostCapabilityRpcGroup`; the engine cannot call Electron.
- The packaged app ships `out/server` beside `out/main`; the server's native dependencies are unpacked as before.
