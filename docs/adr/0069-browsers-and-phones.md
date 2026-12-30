# Watchtower in a browser and on a phone

Status: accepted
Related: ADR 0012 (local data boundary), ADR 0060 (standalone server process), ADR 0068 (other machines over SSH).

## Context

An agent often waits for its user while they are away from the computer. A native phone app needs a paid developer
account and a hosted service for sign-in and delivery. The renderer already talks to a server over a WebSocket.

## Decision

1. **The standalone server serves the desktop renderer.** There is one interface, adapted to small and touch screens,
   and the manifest lets a phone install it. The server stands in for the desktop shell: no native window, embedded
   preview or updater.
2. **The server still listens on 127.0.0.1 only.** It prefers port 4780, so the address survives a restart. A phone
   needs HTTPS to install the app, and reaching the machine is left to a tunnel the user controls. `watchtower pair`
   recognizes Tailscale and prints its address.
3. **A browser is paired once.** `watchtower pair` makes a code that works once, for 10 minutes, and ends after 10
   wrong guesses. The browser exchanges it for a token in an `HttpOnly`, `SameSite=Strict` cookie, and the server keeps
   only the token's hash. An unpaired browser can load the pairing page, the manifest and the icons, nothing else.
4. **The page must come from this server.** Pairing and WebSockets require an `Origin` that matches the host the request
   was sent to, so another site open in the same browser cannot use the cookie.
5. **Removing a browser ends its connections.** `watchtower browsers remove` does not wait for the page to close.

## Consequences

- A paired browser can do what the app can, including commands in the terminal.
- The computer must be on, and the phone must be able to reach it.
- The desktop app does not serve browsers: only the standalone server does.
- On iOS an installed app does not share Safari's cookies, so it is installed first and paired afterwards.
