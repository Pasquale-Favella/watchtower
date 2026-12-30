# Security policy

## Report a vulnerability

**Don't open a public issue.**
[Report it privately on GitHub](https://github.com/Pasquale-Favella/watchtower/security/advisories/new). Only you and the
maintainers can see the report.

Please include:

- the Watchtower version and your operating system
- what an attacker can do, and what access they need first
- the steps or a small proof of concept that shows it
- the agent or tool involved, if there is one

Remove tokens, prompts and private paths from logs and session files before you attach them.

We will confirm the problem with you, prepare a fix and agree on when to publish the details. You will be credited in the
advisory unless you prefer not to be. There is no bug bounty.

## Supported versions

Fixes go into the [latest release](https://github.com/Pasquale-Favella/watchtower/releases/latest). Older versions don't get
separate patches, so please check that the problem is still there in the latest one.

## What Watchtower protects

Watchtower runs on your computer with your user's permissions. **It is not a sandbox for agents.** An agent can do what its
own CLI can do. The access mode you choose for a chat decides what it asks before doing, and does not isolate it from your
system. For untrusted code, use a virtual machine or a container.

These are the boundaries we do defend:

| Boundary              | What must hold                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Local endpoints**   | The server and the MCP endpoints listen only on `127.0.0.1` and give nothing but a health check to a request without a valid token     |
| **Interface**         | The renderer is sandboxed. Content from agents, sessions, repositories or web pages cannot run code in it or reach Node.js or Electron |
| **Workspace browser** | Web pages stay sandboxed. An agent can control only the tabs of its own chat                                                           |
| **Delegation**        | An agent started by another agent never gets more access than the one that started it                                                  |
| **Local data**        | Analytics never changes the session files it reads. Prompts and ledger data stay out of the operational log                            |
| **Stored secrets**    | Environment variables marked as sensitive are encrypted with the operating system's secure storage and never shown again               |
| **Updates**           | A downloaded update is verified before it is offered, and is installed only when you ask                                               |

A way to break one of these is a vulnerability. So is a repository or session file that runs code just because Watchtower
opened or scanned it.

## What is not a vulnerability

- An agent doing something its access mode allows, or something you approved
- Prompt injection that stays within the agent's access mode. Report it to the agent's own project
- Attacks that need control of your user account, or a token you shared yourself
- Cookies shared between browser tabs in the Workspace, which use one profile by design
- What a model provider does with the prompts your agent sends it
- The "unknown publisher" warning. Installers are [not code-signed yet](docs/releases.md#signing-configuration)

Not sure? Report it privately anyway.
