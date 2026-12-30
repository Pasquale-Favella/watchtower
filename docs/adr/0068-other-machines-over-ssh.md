# Other machines in the app, over SSH

Status: accepted
Related: ADR 0012 (local data boundary), ADR 0060 (standalone server process), ADR 0067 (command line client).

## Context

`watchtower --on <host>` uses another machine for one command at a time (ADR 0067). The app needs to show what several
machines are doing and to work on any of them, without an account, a hosted relay or a port open on the network.

## Decision

1. **The server keeps the connections, not the window.** The machines are listed in `machines.json` in the data
   directory. The server keeps one connection to each and publishes the list with every machine's state and chats. Every
   client of that server gets the same list.
2. **A connection is `ssh <host> watchtower bridge`.** The bridge connects to the server of its own machine and copies
   RPC frames between it and stdin and stdout, one per line. Names, keys and known hosts are the user's. The other
   server's token never leaves its machine, and `ssh` never prompts (`BatchMode`).
3. **A window works on one machine at a time.** On another machine it connects to `/machines/<host>/rpc` on its own
   server, which relays the frames unread. Every screen works there unchanged. Changing machine reloads the window, so no
   state of one machine is shown for another, and each machine keeps its own selected chat.
4. **The shell stays local.** Requests it serves itself, such as updates, and the list of machines go to this computer
   whichever machine the window works on. A window can therefore always leave a machine that does not answer.
5. **Both sides run the same version.** The first line of the bridge names it, and a different one is refused: the
   contracts carry no compatibility promise between versions.
6. **Retries are slow.** A lost machine is tried after 5 seconds, then after twice as long each time up to 5 minutes, or
   when the user asks. Windows wait for that connection instead of opening SSH sessions of their own.

## Consequences

- Each window on another machine is a second SSH connection to it.
- What needs the desktop of the machine that runs the server, such as opening a folder in the file manager, is not
  available on a machine without the app.
- A machine that asks for a password or a passphrase at each sign-in cannot be added: it needs a key or an agent.
- Notifications and the orb still follow this computer only.
