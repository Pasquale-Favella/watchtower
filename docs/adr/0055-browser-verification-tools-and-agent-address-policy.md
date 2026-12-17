# Browser verification tools and agent address policy

Status: accepted. Amends ADR 0041.

## Context

Agents drive the right-panel browser through the task-scoped `watchtower-browser` MCP endpoint (ADR 0041). To verify
their own work they also need the errors a page produced, not only its text and pixels. The page diagnostics lived in
the CDP adapter, so nothing was recorded before an agent first attached, and successful requests pushed failures out
of a 24-entry buffer. All tabs of all Projects shared one browser profile, so two local apps on `localhost` saw each
other's cookies. Agents could address any HTTP(S) site, and the panel only showed agent control inside a menu.

## Decision

- Each page records console messages (uncaught exceptions included) and failed requests (HTTP 400 and above, and
  network errors other than cancellations) from its creation, through Electron's `console-message` event and the
  session's `webRequest` events, without the debugger. A bounded ring of 200 entries per page numbers entries with a
  sequence that keeps counting after eviction.
- `preview_logs { tabId?, since?, limit? }` returns `{ entries, cursor, omitted }`. The cursor is the newest sequence
  number; passing it back as `since` reads only what happened after a mark, such as an action. `preview_snapshot`
  with `includeDiagnostics` adds the latest eight entries and the cursor; with an image it reports the screenshot's
  width and height. Reading logs is a read: it needs no tab claim.
- A tab created for a Project uses the persistent partition `persist:workspace-browser-<sha256(projectId)[0..24]>`;
  a tab with no Project keeps the shared `persist:workspace-browser`. The first opener of a tab chooses its profile.
  No browser page uses the application's default session.
- Address policy. `preview_open` and `preview_navigate` accept a URL only when its host is a loopback host
  (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`) or its origin is one the user opened, by the address bar
  or a panel link, in a tab of the same Task. Navigations an agent asks for never add trusted origins. Links the page
  itself follows stay under the existing HTTP(S)-only navigation policy. `file:` URLs stay refused everywhere; a
  local static page is served by a dev server.
- The tab state carries `agentActive` from an agent's first write on the tab until its endpoint scope closes. The
  panel shows a status strip, "An agent is controlling this tab", with a Stop button that pauses agent writes and
  cancels pending operations, and a way to let the agent continue.

## Consequences

- An agent can mark the log, act, and read exactly the errors its action caused, including errors of the first load.
- Logins and site storage no longer leak between Projects. Existing logins in the shared profile are not migrated:
  a Project's tabs start signed out once.
- The address policy keeps an agent on the user's app and the sites the user chose. It is not a sandbox: page
  JavaScript an agent evaluates can still issue requests to other origins, as any page can.
- Buffers, snapshot text, screenshots (2048 px, 4 MB) and tool results (2 MB) stay bounded.

Related: ADRs 0005, 0038 and 0041.
