# Watchtower

Desktop app for local code-assistant token and cost telemetry. Scans on-disk
session data of AI coding tools (providers) into a local SQLite ledger, then
serves query-time analytics views.

## Language

**Packaging target**:
The installer formats the app is built into for an operating system — Windows
NSIS, macOS DMG/zip, Linux AppImage/deb.
_Avoid_: platform build, distributable

**Artifact**:
A packaged installer produced by the build pipeline. One per packaging target.
_Avoid_: build output, installer

**Release**:
A version tag (`v0.x.y`) on the repo whose artifacts are published as a
GitHub Release with all three packaging targets attached. Nothing is a release
until the tag exists.
_Avoid_: drop, build

**Sign-ready**:
A packaging configuration that signs artifacts when signing credentials are
present in the environment and skips signing cleanly when they are absent.
Sign-ready is not signed.
_Avoid_: code-signed

**Full Disk Access**:
The macOS TCC permission required for the app to read other applications'
data (provider session files). Without it, a scan finds zero sources on macOS
only; Windows and Linux have no equivalent gate. Code identifiers abbreviate
this as `fda` (e.g. `fdaNeeded`, `open-fda-settings`); prose should use the
full term.
_Avoid_: disk access, permissions

**Scope**:
The active filter for analytics views — a period (or custom date range) plus an
optional provider filter; every data fetch consumes it.
_Avoid_: filter settings, date range

**Section**:
An Analytics screen: overview, sessions, pull requests, spend, optimize,
models, compare, coach & skills. The Analytics sidebar and its shortcuts
navigate between them.
_Avoid_: page, tab

**Application vertical**:
One of the app's three working areas: Workspace, Design or Analytics. The sidebar switcher
selects the vertical and its navigation. Workspace lists Tasks from every Project in
one list grouped by status, each naming its Project;
Design lists the designs of each Project; Analytics groups Sections.
_Avoid_: workspace section

**Command palette**:
The single keyboard-driven launcher (`Mod+K`) listing Sections and Actions.
Global search is a future row source, not a synonym for the palette.
_Avoid_: global search, quick switcher, command menu

**Command**:
One row in the command palette — either a Section or a registry Action.
_Avoid_: shortcut, action

**Coach & Skills**:
The unified chat section (ADR 0017): one ephemeral chat with a single harness agent that serves two
scopes, coaching analysis and skill authoring, grounded in the ledger through the read-only
`watchtower-ledger` MCP endpoint (ADRs 0020, 0046). The chat runs on the Workspace stack under a hidden
**Coach project** (ADR 0045). It survives navigation and is discarded by New chat or at the next startup.
Skill crafting is conversational; the detected-pattern chips on the empty state seed the composer rather than
sending (ADR 0021, ADR 0045).
_Avoid_: coach section, skills section, coach workspace

**Project**:
A registered local folder. A Git Project has a stable repository identity.
A directory Project is identified by its canonical folder path. A display
name or path leaf is not an identity.
_Avoid_: repository name

**Workspace Checkout**:
A concrete working tree or directory for a Project. A main checkout and a
worktree are distinct checkouts.
_Avoid_: workspace folder

**No project**:
A chat in a folder managed by Watchtower under the app profile. Each new chat
has its own directory checkout, with no Git setup. Side chats share their
parent's checkout. The internal Project keeps execution and recovery
identities valid and stays out of the user Project picker.

**Coach project**:
The hidden internal Project under which the single live **Coach & Skills** chat runs. Like **No project**, it
has a managed checkout under the app profile: a plain directory without Git (a legacy Git-backed folder is
tolerated, never used). It never appears in Project pickers, listings, search, delegation or side chats.
_Avoid_: coach workspace, temp workspace

**Director**:
An agent that looks at stopped chats and moves them on for the user: it answers, or says why it did not (ADR 0062).
It runs in one persistent chat under the hidden **Director project**. Unlike the Coach chat, that chat survives a
restart.
_Avoid_: supervisor, autopilot, doctor

**Director project**:
The hidden internal Project of the Director chat. Like the **Coach project**, it has a managed checkout without Git and
never appears in Project pickers, listings, search, delegation, side chats, forks or chat tools.
_Avoid_: director workspace

**Stopped chat**:
A top-level chat in a Project chosen for Director whose last Run completed or failed at least 3 minutes and at most
7 days ago, with no open request, queued message or active Delegated Task, and no Director proposal for that Run. A
chat the user stopped does not count, even when its turn still completed or failed.
_Avoid_: blocked chat, stuck chat

**Director proposal**:
What Director concluded about one stopped chat: an outcome (message, retry, needs the user, finished, skipped), a
reason and, for a message, a draft. There is at most one per Run a chat stopped on, and it expires when the chat moves
on.
_Avoid_: suggestion, action

**Director lesson**:
A rule the user taught Director, for one chat, one Project or everywhere. It is stored on this computer only.
_Avoid_: memory, preference

**Design**:
A set of screens for a Project, arranged on the canvas of one or more pages (ADR 0063). It belongs to the Project, not to
a checkout, and is stored on this computer only.
_Avoid_: mockup, artboard file

**Screen**:
One HTML document of a design, with a size, a place on its page and a status: draft, in review, approved or implemented.
Every write adds a **version**, and approval belongs to one version.
_Avoid_: frame, artboard

**Layer**:
An element of a screen that the user can select on the canvas or in the list. A **frame** is a layer that takes in what
is drawn or dropped on it.
_Avoid_: node, object

**Design library**:
What the designs of a Project share: **tokens**, fonts and **components**. Each change makes a new revision, and a screen
keeps the revision it took until it is updated.
_Avoid_: design system, style guide

**Design token**:
A named color, size, font or shadow, with one value per **theme**. The first theme is what a screen shows when it names none.
_Avoid_: variable, style

**Component**:
A layer that the Project keeps for use on many screens. It offers **properties**: a text, a layer to show or hide, a
**slot** whose content belongs to each instance, or a **variant**, whose options are looks of the whole component.
_Avoid_: symbol, master

**Instance**:
A copy of a component on a screen, marked with the revision it was made from. It becomes plain layers when it is
**detached**.
_Avoid_: symbol

**Task**:
The user's objective and its delivery lifecycle, independent of any one agent
attempt. Completing an attempt does not complete the Task.
_Avoid_: run, prompt

**Conversation**:
An ordered discussion associated with a Task. A Task may have multiple
Conversations, including forks.
_Avoid_: session

**Side chat**:
An independently addressable Task and Conversation linked to a parent
Conversation at a fixed point in its history. Unlike a Delegated Task, a side chat is started by the user and seeded from a fixed parent snapshot.
is hidden from Task listings, and is opened from the parent's right panel.
Bringing it back queues its history for the parent's next Run (ADR 0043).
_Avoid_: reply branch

**Chat fork**:
A new chat started from one finished response of another chat. It holds the conversation up to and including that
response, in the same Project and with the same agent, and stays linked to the response it came from (ADR 0056).
_Avoid_: branch, copy

**Reply**:
A message that answers one earlier response. It names the response by identity; the response's text is not copied
into the prompt (ADR 0056).
_Avoid_: quote

**Context handoff**:
Prior Conversation context supplied when the next Run changes Harness
Connection and starts a new Agent Session in that same Conversation.
_Avoid_: session resume

**Forge**:
A hosting service whose pull requests Watchtower reads and changes: GitHub, GitLab, Bitbucket, Azure DevOps or
Forgejo/Gitea. A checkout's remote decides its forge; Settings › Source control can assign a self-hosted host to a
forge and hold its credentials (ADR 0050). A forge's own word for a pull request (GitLab's "merge request") is used
in the UI.
_Avoid_: provider, git provider (a provider is a telemetry source; a Harness is a coding agent)

**Harness**:
A coding-agent tool the app drives through a supported integration. A Harness
may expose multiple models and interaction modes; its integration protocol is
distinct from a telemetry Provider.
_Avoid_: provider (a provider is a telemetry source in the pipeline)

**Harness Settings**:
The user's main-owned configuration of each Harness Instance: enabled, display name, accent colour, binary path,
launch arguments, environment variables (sensitive ones encrypted and never shown back), custom models and
model preferences (ADR 0048). The Settings pane that edits them is labelled "Providers"; that is a UI label
only, not a telemetry Provider.
_Avoid_: provider settings, harness config

**Harness Driver**:
An integration Watchtower knows how to run: one of the spec-backed Harness kinds, Antigravity, or external ACP
agents (`acp-registry`). A driver describes what an instance of it can configure (ADR 0049).
_Avoid_: provider type, harness kind (a kind is a spec-backed driver)

**Harness Instance**:
One configured use of a Harness Driver, keyed by an instance id: identity, enablement, environment variables and the
driver's own config. Each driver except `acp-registry` has a default instance whose id is the driver kind; it is
synthesized until edited. Users add more through "Add provider" (ADR 0049).
_Avoid_: provider, account, profile

**ACP Registry Agent**:
An agent listed in the public Agent Client Protocol registry that an `acp-registry` Harness Instance can run after
the user prepares it (download or npx/uvx install into Watchtower's managed prefix). A local ACP agent is a command
the user types instead (ADR 0049).
_Avoid_: plugin, extension

**Harness Maintenance**:
Keeping an installed Harness CLI current: the **version advisory** (current, behind latest or unknown, from
the tool that installed it or its vendor's release channel), the **installation ownership** (npm, pnpm, bun, yarn,
volta, mise, vite-plus, brew, native, bundled, manual, unknown) and the explicit **harness update** Watchtower runs
for installations it can attribute (ADR 0048).
_Avoid_: provider update, auto-update

**Harness Connection**:
A named installation and authentication context for a Harness. It contains no
plaintext credential.
_Avoid_: Harness session

**Agent Session**:
A durable association to one native agent conversation and its driver,
connection and checkout context. It is not a process.
_Avoid_: run, subprocess

**Agent Goal**:
A persistent objective tracked by a Harness inside an Agent Session, with its
own status and usage accounting. It does not replace the Task's objective or
delivery lifecycle.
_Avoid_: task, run

**Driver Connection**:
A scoped runtime resource for protocol IO and process resources. Its lifetime
may serve one or more native Agent Sessions when the driver supports it.
_Avoid_: Agent Session

**Agent Run**:
One attempt to submit work through an Agent Session. A retry is a new Run;
finishing a Run does not establish Task delivery.
_Avoid_: session, conversation

**Delegated agent**:
A child agent a Harness starts natively during a Run, such as a Claude Agent call or a Codex collaboration call. Its native identity and progress belong to that Harness; it does not become a Watchtower Task.
_Avoid_: side chat, delegated task

**Delegated Task**:
A Task that an Agent Run starts through the orchestration tools, on any Harness Connection. It is a full Task with its own Conversation, Agent Sessions and Runs, linked to its parent Run by a Delegation. Settling a Delegated Task does not complete the parent Task.
_Avoid_: subtask, sub-agent, child run

**Delegation**:
The durable link from a parent Agent Run to the Delegated Task it started. It records the isolation, access mode, wake policy, status, result snapshot and whether the parent has read the result.
_Avoid_: handoff, spawn

**Delegation wake**:
A message queued into the parent Conversation when a Delegated Task settles. It carries the Delegated Task's result as data for the parent Agent to read.
The settlement owes it through the Effect outbox.
_Avoid_: notification, callback

**Effect outbox**:
The workspace store's record of side effects a committed change still owes, such as queuing a Delegation wake or
running the follow-up pump (ADR 0052). An entry is written in the same transaction as the change, executed after
commit by the current owner, retried until it succeeds, and may run twice after a crash, so every effect is
idempotent. Native steering and request responses are not outbox effects: they are never retried.
_Avoid_: job queue, task queue, event bus

**Orchestration tools**:
The in-app MCP tools an Agent Run uses to list delegation targets, start Delegated Tasks, read their status and cancel them, and to list, read, message, wait for and open other chats. The server is bound to one Agent Run by a bearer credential.
_Avoid_: agent tools, MCP tools

**Chat link**:
A Markdown link `[title](watchtower-chat://<task>/<conversation>)` that names a chat by identity. A user cites a chat
with one, an agent names a chat with one, and both render as a chip that opens the chat. The agent reads the cited
chat itself; its history is not copied into the prompt (ADR 0051).
_Avoid_: chat snapshot, thread link

**Chat message**:
A message one chat's agent sends to another top-level chat through the orchestration tools. It is queued in the target
Conversation with its sender recorded, runs no broader than the sender's access, and does not wake the sender when
answered (ADR 0051). A Delegated Task sends chat messages only to its parent chat, to report or ask while it works, and
its parent answers with `delegation_send` (ADR 0054).
_Avoid_: delegation, handoff, notification

**Opened chat**:
A top-level chat that another chat's agent opened with `chat_open`. It is a normal chat the user can open, read
and continue, linked to the chat that opened it, and its first Run is a chat message from the opener (ADR 0057).
_Avoid_: child chat, spawned thread, Delegated Task

**Work Artifact**:
An output of managed work, such as a patch, report or handoff package. It is
distinct from an Artifact, which remains a packaged installer.
_Avoid_: Artifact

**Alias**:
A custom price that copies another model's prices: calls of an unrecognized
model are priced as if they ran on the mapped model.
_Avoid_: map to model, add alias

**Price override**:
A custom price entered manually as input/output rates for a model; it wins
over any other price source.
_Avoid_: manual price, manual

**Server**:
The process that owns the engine: the ledger, Workspace, harnesses, terminals
and MCP endpoints, behind one authenticated loopback endpoint. It runs without
Electron, launched by the Shell or alone.
_Avoid_: backend, daemon, main process

**Shell**:
The Electron desktop process: windows, tray, orb, updater and native dialogs. It
launches and supervises the Server and attaches to it as its host.
_Avoid_: host app, client, main process

**Host capability**:
Something only the Shell can do for the Server: the OS secret store, file
dialogs, opening or revealing a file, the Workspace browser, drawing the
small image of a design's screen. Without a Shell it
is unavailable.
_Avoid_: native bridge

**Operational log**:
The append-only local record of app lifecycle and errors, containing no
prompts and no ledger facts.
_Avoid_: telemetry, diagnostics bundle, console log

**Associated spend**:
The spending within Scope for sessions supporting a finding or delivery outcome.
It does not establish how much of that spending was avoidable.
_Avoid_: wasted money, lost spend, savings

**Delivery outcome**:
The available evidence linking a session's work to changes on the inspected
main reference, including unknown or unmatched evidence.
_Avoid_: productivity verdict, abandonment

**Modeled opportunity**:
A pattern whose possible improvement depends on stated assumptions rather than
a measured reduction in spending.
_Avoid_: realized savings, guaranteed savings

## Rules

- A parent Run can start any number of Delegated Tasks. Each starts in its own Conversation. Delegation depth is limited to 1.
- A Delegated Task's Runs never exceed the access mode of the Run that started them.
- A chat message's Run never exceeds the sender's access mode nor the target chat's last one. A chain of chat messages stops after 4 hops, including the messages between a parent chat and its Delegated Task.
- A Director message carries the user's authority: its Run uses the access mode the target chat last had, and it continues a chat whose last Run failed. It never continues an interrupted, uncertain or recovery-required Run.
- Only the user approves a screen, and a screen's HTML never runs script or reaches the network.
- An opened chat runs no broader than its opener. A Run opens at most 4 chats, and a chat opened by an opened chat cannot open more.
- Delegated Tasks are not listed in the sidebar; their parent's row stands for them. Archiving or restoring a Task does the same to its Delegated Tasks.
- The README's platform claim (Windows | macOS | Linux) is the product
  promise; packaging config must never regress below it (ADR 0015).
- Providers auto-detect from local files and never require API keys (ADR 0012).
- A Harness never requires an API key. A user can supply one as a sensitive Harness Settings variable.
  It reaches main through the private local write request, is encrypted at rest, and is redacted on reads and
  events (ADR 0048). The Antigravity API key follows the same rules when the user picks that sign-in (ADR 0049).
