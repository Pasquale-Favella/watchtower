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
2. **The server still listens on 127.0.0.1 only.** It prefers port 4780, so the address survives a restart. When another program has that port the server takes a free one and serves no
   browser, since phones would reach the other program. A phone needs HTTPS to install the app, and reaching the machine is left to a tunnel the user controls. `watchtower pair`
   recognizes Tailscale and prints its address.
3. **A browser is paired once.** `watchtower pair` makes a code that works once, for 10 minutes, and ends after 10
   wrong guesses. The browser exchanges it for two secrets, of which the server keeps only the hashes: a token in an
   `HttpOnly`, `SameSite=Strict` cookie, and a key in the page's own storage. A cookie also reaches whatever listens on
   the other ports of the same host, such as a development server, so it only loads the app's files. Connections need
   both. An unpaired browser can load the pairing page, the manifest and the icons, nothing else.
4. **The page must come from this server.** Pairing and WebSockets require an `Origin` that matches the host the request
   was sent to, over HTTPS unless the browser is on this computer, so another site open in the same browser cannot use
   the cookie.
5. **Removing a browser ends its connections.** `watchtower browsers remove` does not wait for the page to close.
6. **Notifications use Web Push, sent by the server itself.** While a browser wants them, the server follows its own
   chats and those of the other machines, and tells it when one waits for the user, finishes or fails. Each server makes
   its own keys, so there is no account and no service of ours. The browser maker's push service delivers the message
   and cannot read it. A tap opens the chat.

## Consequences

- A paired browser can run commands in the terminal. What needs a window or a dialog on the computer, such as opening a
  file in an editor, is not offered.
- Another user of the computer who takes the preferred port while the server is down can show a false page at the
  phone's address and take both secrets. A port has no owner while nothing listens on it, so a server that other people
  can sign in to should not serve browsers.
- The computer must be on, and the phone must be able to reach it.
- The desktop app does not serve browsers: only the standalone server does.
- A push service learns that a message was sent to a device, and when.
- On iOS notifications work in the installed app only.
- On iOS an installed app does not share Safari's cookies, so it is installed first and paired afterwards.
