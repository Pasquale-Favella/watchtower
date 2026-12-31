# Using Watchtower

This guide covers day-to-day use: keyboard shortcuts, the Workspace sidebar,
the Design canvas, the period and provider scope that every Analytics view shares, what each of
the eight Analytics sections shows, Settings, and updates.

## Keyboard shortcuts

Shortcuts are declared once in the shortcut registry
(`src/renderer/app/shortcuts.ts`, over the table in
`src/shared/lib/shortcuts.ts`, ADR 0001), which drives both their
registration and every place the UI renders them. `Mod` resolves to `⌘` on
macOS and `Ctrl` on Windows and Linux.

| Shortcut    | Action                                                      |
| ----------- | ----------------------------------------------------------- |
| `Mod+1`     | Overview                                                    |
| `Mod+2`     | Sessions                                                    |
| `Mod+3`     | Pull requests                                               |
| `Mod+4`     | Spend                                                       |
| `Mod+5`     | Optimize                                                    |
| `Mod+6`     | Models                                                      |
| `Mod+7`     | Compare                                                     |
| `Mod+8`     | Coach & Skills                                              |
| `Mod+,`     | Settings                                                    |
| `Mod+R`     | Refresh                                                     |
| `Mod+B`     | Toggle sidebar                                              |
| `Mod+K`     | Command palette                                             |
| `Mod+O`     | Add project (Workspace)                                     |
| `Mod+Alt+N` | New chat without a project (Workspace)                      |
| `Mod+Alt+O` | Summon Watchtower (global — works with every window hidden) |

**Summon Watchtower** is the one OS-wide shortcut: the main process registers
it, so it works while Watchtower lives in the tray. With the app window on
screen it focuses the window; otherwise it floats the orb and unfolds its spend
panel (turning _Show floating orb_ back on if it was off); pressed again with
the panel open, it opens the full app.

## Workspace

The sidebar lists the chats (Tasks) of every Project. The chats ready for your
next message come first, as full cards. The others take one line each and are
grouped by status: **Needs attention**, above the ready chats when it has any,
then **Working**, **In progress**, **Blocked**, **In review**, **Completed**
and **Archived** below them. Each ready card names its Project (**No project**
for app-managed chats), and a small Watchtower mascot acts out what the chat is
doing: thinking, working, waiting for an approval or an answer, delegating, or
done. Search covers the loaded chats and Project names;
**Show more** at the end of a list reveals the next chats and loads older ones
when needed. Groups can be collapsed, and Watchtower remembers your choice.

Drag the sidebar's edge to resize it, or focus the edge and use the arrow keys.
Double-click restores the default width; a click collapses the sidebar to icons.

- **Add project** (`Mod+O`) registers any local folder, with or without Git.
  Browse to one, create a new repository or clone one. A plain folder can be
  turned into a Git repository in place later.
- **New chat without a project** (`Mod+Alt+N`) starts a chat in a fresh
  folder that Watchtower manages under its profile, with no Git setup.
- **The composer** sends a message, queues a follow-up while the agent works,
  or steers the running turn when the agent supports it. Its tooltip lists the
  keys.
- **References in the composer**: `@` lists files, and once you type part of
  a title or name it also lists your other chats and the models of your
  connected harnesses. `#` lists the checkout's pull requests, at the start of
  a word or after an opening bracket such as `(#12`. A chat becomes a chip
  linked to that chat: the agent reads the chat itself when the message runs,
  and the chip opens the chat. A pull request becomes a chip linked to a
  read-only snapshot that the agent reads when it needs it. A model becomes a chip whose text, `model:<connection>/<model>`,
  names a delegation target. It never switches the chat's own model.
- **Chat links**: the link button on a chat's sidebar row copies a link to it.
  Pasted into a composer it becomes a chat chip. You can also drag the row onto
  a composer to drop the chip where you release it. Agents name chats with the same
  links, and they render as chips that open the chat.
- **Chats talking to each other**: an agent can read your other chats and send
  a message to another chat's agent when you ask it to. The message shows in
  that chat on the agent side, under the name of the chat that sent it; it
  starts the chat when it is idle, joins the running turn when the agent can
  take it mid-turn, and never runs with more access than the sender has. The
  other agent answers in its own turn; the sender reads that answer only when
  it needs it.
- **Delegates** started by the agent appear in a strip above the composer with
  their live status (queued, running, waiting). Each starts immediately in its
  own conversation, never gets more access than its parent, and cannot
  delegate further.
- **Side chats** open from the right panel, share the parent's checkout, and
  **Bring back** queues their findings for the parent's next run.
- Under a finished response, next to **Copy**, **Fork** opens a new chat in the
  same project with the conversation up to that response and the same agent
  and model; the new chat says where it was forked from, and the original shows
  the fork under the response. **Reply** puts a chip naming the response at the
  start of your draft, so the agent reads your message as an answer to it.

The [Workspace browser](workspace-browser.md) guide covers the Task browser
and the agent's browser tools.

## Design

Switch to **Design** in the sidebar to lay out the screens of a project before an agent builds them. Each project has its
own library, and every worktree of the project shows the same designs. They are stored on your computer.

A design has one or more pages, and each page is a canvas of screens. **Add screen** imports an HTML file, or
adds a blank phone, tablet or desktop screen. Select a screen, then click inside it to edit its layers.

| On the canvas                                    | Action                                      |
| ------------------------------------------------ | ------------------------------------------- |
| Drag the background, `Space` and drag, or scroll | Move around                                 |
| Pinch, or `Mod` and scroll                       | Zoom at the pointer                         |
| Double-click a screen, or `Enter`                | Zoom to the screen                          |
| Arrow keys, faster with `Shift`                  | Move around                                 |
| `Alt` and an arrow key                           | Select the next screen in that direction    |
| `+`, `-`, `Mod+0`, `Shift+1`                     | Zoom in, zoom out, actual size, show it all |
| `Esc`                                            | Clear the selection                         |

### Edit a screen

The toolbar holds the tools: **Select** (`V`), **Hand** (`H`), **Frame** (`F`), **Rectangle** (`R`), **Ellipse** (`O`),
**Pen** (`P`), **Text** (`T`) and **Image** (`I`). Drawing a frame outside the screens adds a screen of that size. On a
screen, a frame holds what you draw or drop on it, and the layers you draw it around unless that would change them. With
the pen, click for corners and drag for curves; `Enter` or a click on the first point ends the path. Drag a screen by
its name to move it.

| With layers                             | Action                                           |
| --------------------------------------- | ------------------------------------------------ |
| Click, or `Mod` and click               | Select the layer, or the innermost one           |
| Double-click, or `Enter`                | Go inside a layer, or type in a text             |
| `Esc`                                   | Go back to what holds the layer                  |
| `Shift` and click, or drag a box        | Select several                                   |
| Drag                                    | Move the layer, or change its order in a layout  |
| `Mod` and drag                          | Move it out of the layout, without snapping      |
| `Alt` and drag                          | Copy it                                          |
| `Alt` over another layer                | Show the distances                               |
| Arrow keys, ten times with `Shift`      | Move by a pixel, or change the order in a layout |
| `Mod+A`                                 | Select every layer beside it                     |
| `Mod+D`, `Mod+G`, `Mod+Shift+G`         | Duplicate, group, ungroup                        |
| `Mod+]`, `Mod+[`                        | Move later or earlier in the order               |
| `Alt` with `A`, `H`, `D`, `W`, `V`, `S` | Align left, center, right, top, middle, bottom   |
| `Mod+C`, `Mod+X`, `Mod+V`, `Delete`     | Copy, cut, paste, delete                         |
| `Mod+Z`, `Mod+Shift+Z`                  | Undo, redo                                       |

- **Layers** lists what the selected screen holds. Drag to reorder, double-click to rename, and hide or lock a layer.
- **Style** changes size, layout, fill, stroke, shadow and text. Drag a field's label to change its number, or type a
  sum such as `100/3`. **HTML** shows the same layer as code, which you can edit and apply.
- **Rulers** (`Shift+R`) measure the page. Drag from a ruler to add a guide that layers snap to, and back to remove it.
- **Saving** is automatic, and what a closing window could not save returns when the design opens
  again. If an agent changes the screen while you edit it, your changes are applied to its version.

### Components, tokens and fonts

**Components and tokens**, under a project's designs, holds what all of them share.

- **Tokens** are named colors, sizes, fonts and shadows. Pick one with the diamond beside a field, or keep a color of the
  screen as a token from its color picker. Add a theme, such as `dark`, to give each token another value, then choose the
  theme of a screen in **Style**.
- **Font files** can be dropped anywhere on the tokens, or added with `+`. The app reads the family, weight and style from
  each file, and the font appears in the **Font** field of every screen.
- **Components.** Right-click a layer and choose **Make component**, then insert it on other screens from the toolbar.
  Change a copy as you like, or select a layer in it and choose **Make a property**, so that every copy can set its
  text, whether it shows or what it holds. Variants give the component other looks. The menu beside each property renames
  or deletes it, and **Update component** brings the changes of one copy to the component.
- **Updates wait for you.** Screens keep the look they had until you update them. The page says how many are behind and
  shows each one before and after. Approved screens are left out unless you choose them. Using a token, a theme or a
  font on a screen brings that screen all the tokens as they are now.
- **Undo.** `Mod+Z` on this page takes back changes to tokens, themes and fonts. Deleting a component is final, but its
  copies keep their look.

### Versions and statuses

- **Versions.** Changes to what a screen contains add a version; your own edits within ten minutes share one. Select a
  screen to look at an earlier version or restore it.
- **Statuses.** A screen is a draft, ready for review, approved or implemented. Only you can approve one, and approval
  holds for the version you saw. If the screen changes later, it reads **Changed since approval**.
- **What a screen can show.** A screen runs no script and loads nothing from the internet, so remote images and fonts in
  an imported file do not appear. Images and fonts embedded in the file do, and so do those you add in the app.

The first time you open a large design, Watchtower draws a small image of each screen, starting with those in view.

## Updates

The sidebar footer has two icon buttons. **Settings** opens Settings (`Mod+,`).
**Updates** shows what is waiting and runs the next step when you click it.
Hover or focus it for a short summary.

- **Check for updates** looks for a newer Watchtower release and asks each
  coding agent CLI for its latest version. Nothing is downloaded or installed.
- **Update available** downloads the new release when you click it. Usually
  Watchtower has already downloaded it in the background. If a download fails,
  click again to retry.
- **Restart to update** appears once the download is ready. It asks first, then
  closes Watchtower, installs the update and opens it again. Running agents and
  terminals stop. If the update was not applied, the next offer says so.
- **Update everything** appears when at least one coding agent can be updated
  with one click. It lists the app update and each agent update with its own
  checkbox. Coding agents update first, one package manager command each, then
  Watchtower downloads its own update and asks to restart.
- **What's new** shows the release notes of an available update in the Updates
  popover. Settings > General > Appearance & updates shows the same notes in a
  **What's new** dialog, with a link to the release page.
- **Harness update pill**: while a coding agent updates, a pill above the footer
  shows its progress. When the update finishes, the pill reports success for a
  few seconds. A failure stays until you dismiss it. Click the pill to open
  Settings > Workspace > Providers.

**What is checked, and when.** Watchtower checks for its own updates shortly after
launch, every hour, and after the computer wakes from sleep. The check reads
release information from GitHub Releases. When it finds an update, Watchtower
downloads it in the background, unless the connection is metered. Installing
always waits for your click. On macOS builds without a Developer ID signature,
Watchtower only checks and links to the release page.

Coding agents are checked at launch and every hour. The check asks the tool that
installed each CLI for the latest version: npm, pnpm, bun, Yarn, Volta, mise,
Vite+ or Homebrew. A check you start yourself also refreshes Homebrew's list of
versions first. For Claude Code and Codex installed with their own installer,
Watchtower reads the latest version from `downloads.claude.ai` and
`releases.openai.com`. Those requests carry no information about you or your
installation. If a version cannot be read, it shows as unknown. Every coding agent
update waits for your click.

To stop the automatic checks and downloads, turn off **Automatically check for
and download updates** under Settings > General > Appearance & updates. The
manual buttons keep working.

## Scope: period and provider

Every Analytics section shares the same **period switcher** (Today, 7D, 30D, Month, 6M,
Life, or a custom date range) and **provider filter**, and every data fetch
consumes the active scope. The Coach & Skills chat is the one exception: it takes no scope
from these controls. It reads your full lifetime ledger unless your message names a window, and it says which window
its numbers cover.

## The Analytics sections

### Overview

Cost, calls, session count, input/output/cache tokens, savings, and estimated
cost at a glance, plus a zero-filled daily chart, top models, top activities
with per-category one-shot rates, tools, MCP servers, skills, and subagents.

The **efficiency grade** (A+ to F) is a single score combining:

- **One-shot rate**, the share of edit turns that succeeded without retries
- **Cache hit**, the share of input served from cache
- **Retry tax**, spend lost to retried edits, broken down per model
- **Routing waste**, what your spend would have cost on the cheapest reliable
  model, per model
- **Pricing coverage**, the share of calls priced from real data rather than
  $0 fallbacks

A **workflow** card reports correction rate, median time-to-first-edit, and
the most reworked files. Local-model usage (free models mapped to a paid
baseline) is tracked separately as savings.

### Sessions

Full history in a filterable table, by project, provider, period, or
free-text search across user messages and bash commands. Opening a session
shows its timeline: each turn's user message, classification, git branch, PR
refs, retries, and every assistant call with its model, speed, tools, MCP
tools, skills, subagents, and token/cost detail.

### Pull Requests

Sessions are correlated with the project's git history so spend lands on the
PR that shipped it, turn by turn, with the branch context each turn recorded.
Rows show per-PR cost, calls, sessions, and time span, and a PR opens in your
browser with one click. **Check status** in an expanded row asks the PR's forge
for its title, state and size, with the credentials in Settings > Workspace >
Source control. No forge is contacted until you press it, and only a forge's
public host or a host you added there.

### Spend

Two stacked daily charts (by model, by project) and a **Sankey flow** linking
the top models and projects by cost, with an "Other" rollup. The window is
zero-filled, so days with no recorded data are visible rather than silently
missing.

### Optimize

Waste groups findings into setup recommendations, habits, and information
for review. Each finding distinguishes observed counts from modeled quantities,
states its assumptions, and links to supporting sessions where available.
Expanding a finding also shows a copyable suggestion. Copying one does not
mark it applied or effective, and Watchtower does not edit setup files. A setup
finding can also open in a new Workspace chat: its explanation and suggestion
are added to the draft, and nothing is sent until you submit it.
Associated spend shows those sessions' scoped cost. It does not establish
recoverable savings, so unsupported savings totals stay unavailable.

The findings cover file reads, read/edit behavior, cache warmup and reuse,
MCP configuration and usage, definition usage, rework signals, expensive
sessions, explicit tool failures, and interrupted calls. Claude-specific
setup checks require Claude observations. Delegated sessions retain their
spend and are excluded from standalone behavior comparisons. Setup health
uses eligible setup findings and shows insufficient evidence when coverage
cannot support a grade.

Outcomes runs local Git inspection when opened. It shows session spending
with matched main changes, reverted changes, mixed evidence, unmerged changes,
unmatched sessions, ambiguous attribution, or unknown inspection. Expand a row
for the matched SHAs, attribution window, and inspection details. Reverts
includes mixed sessions so surviving work remains visible.

When commit timing leaves a session unmatched, unmerged or ambiguous, the pull
requests it referenced can settle the outcome: a squash merge counts once a
main commit made after the session started names that pull request, in the
message format of GitHub, GitLab, Bitbucket, Azure DevOps or Forgejo. This also
reads only local history, and only for pull requests on the repository's
`origin`.

Commit attribution uses the tightest containing session window, with a
one-hour allowance after the last recorded call. It is a heuristic. Research,
reviews, work in progress, delayed commits, and rewritten history can have
no matched delivery evidence. A missing repository or failed inspection stays
unknown. Outcome amounts are associated session spending, not proven losses.
Watchtower does not fetch repositories or call a hosting service to verify PR
delivery.

### Models

Per-model rows with cost, calls, tokens, and savings, switchable to per-task
and per-category breakdowns. An **audit** view exposes exactly where every
number comes from. Models the pricing data does not know get a `$0.00` row
plus an inline quick-add: type an alias or a price override and the affected
rows repaint instantly (no rescan; pricing is applied at query time).

### Compare

A model-pair picker over every model detected in the selected period, then a
side-by-side card of performance and efficiency metrics: one-shot rate, retry
rate, cost per call, cost per edit, output tokens per call, and cache-hit
rate, plus per-category one-shot bars and a working-style summary.

A project picker narrows the comparison to one project. Projects that share a
name are told apart by their path, and sessions without a recorded folder are
grouped as an unknown project per provider.

### Coach & Skills

A coaching chat with one harness agent. It answers from your usage ledger through the read-only `watchtower-ledger`
MCP endpoint, and it drafts skills in the same chat. The chat runs on the Workspace stack, so the composer, the harness
picker and Harness Connections work as they do in Workspace.

- **Pick a harness.** The picker lists the coding-agent CLIs detected on this machine (Claude Code, Codex, OpenCode,
  Gemini, …) and whether each one is signed in. Model and mode pickers appear only when the selected harness declares
  them. Your picks are shared with Workspace and remembered. If a harness needs an API key, set it up in its Harness
  Connection. There is no separate Coach switch for keys.
- **Ask about your usage.** The agent reads your full lifetime ledger. It uses the window you name in your message
  ("last 30 days", "Claude only") and states which window its numbers cover. The Analytics period and provider are not
  sent to it.
- **Only the ledger is read-only.** The ledger tools only read, so they run without an approval prompt: Claude and
  Codex approve the ledger server as a whole because every tool on it reads, and ACP agents approve by tool name while
  the ledger endpoint is attached. The agent's own tools (shell, file edits) follow the access mode you pick in the
  composer, as in Workspace, and work in an app-managed Coach folder, not in your projects. The coach chat has no
  orchestration tools, so it cannot start Delegated Tasks, and it has no browser. Subagents that a harness starts on
  its own still run as they do in Workspace.
- **Skills are crafted in the chat.** The suggested-skill chips on the empty state show the patterns detected in your
  current Analytics window, with their frequency, spread and cost. A chip fills the composer with a skill-crafting
  request. Review it and send. The agent drafts a SKILL.md grounded in your real invocations.
- **Save…** on an assistant message saves its text as a skill file through the system save dialog.
- **Streaming.** Answers stream live: thinking, tool calls, then the answer. **Stop** interrupts the running answer.
- **Switching harness** applies to the next message. That message starts a new session on the new harness with a
  bounded handoff of the chat so far. Nothing is cleared and no confirmation is asked.
- **New chat** (above an active chat) asks for confirmation, then interrupts a running answer and discards the chat and its history. The chat stays while you
  move between sections, but it is not kept across a Watchtower restart.
- Workspace features that need a project folder are hidden in the chat: the checkout strip, @file mentions, the
  terminal, the details panel, the file preview, diff, review, browser and pull-request panels, and side chats.

## Settings

`Mod+,` opens Settings. Its rail has three groups.

**General**

- **Appearance & updates** sets the light, dark or system theme. It also shows
  the app version and update status, the **Check for updates**, **Download update**
  and **Restart to install** controls, and the **What's new** notes. The
  **Automatically check for and download updates** switch is on by default; see
  [Updates](#updates). Unsupported installations offer a release-page link. See
  [app updates](releases.md).
- **Privacy & data** shows where data is stored, the database, data and pricing
  cache sizes, and offers a full data wipe (config survives).
- **Local MCP** lets MCP clients on this computer read the ledger through a
  token-protected loopback endpoint, started on demand or at launch.

**Analytics**

- **Display & scanning** sets the display currency, the default period, the
  background scan cadence (Manual, 30s, 1m, 3m, 5m, 10m) and the Claude config
  directories the scanner aggregates
- **Sources** lists the tools detected on this machine and their data
  locations. The coding agents Watchtower runs are configured under
  Workspace > Providers.
- **Pricing** sets input/output rates (USD per 1M tokens) for any model; the
  ledger stores raw tokens, so display cost recomputes on read
- **Model aliases** map an unpriced or renamed model to a priced one
- **Export** writes full-history CSV or JSON in the currently selected display
  currency through a native folder/file picker
- **Skills detection** tunes the frequency × spread gate that decides when a
  repeated pattern in a window becomes a suggested-skill chip in the Coach
  section

**Workspace**

- **Agent defaults** picks the Harness Connection and access mode that new
  chats start with, or asks each time
- **Source control** shows which Git and hosting integrations were found
  (rescan on demand), whether GitHub is offered, and the default pull request
  merge method (squash, merge commit or rebase)
- **Providers** configures each coding agent Watchtower can run (a Harness).
  Pick one from the list; agents that were not found are under **More**. Each
  one has:
  - **Enabled**: a disabled agent is not detected as available and is left out
    of the model picker. Its existing chats are kept.
  - **Display name** and **Accent colour**: how the agent is named and tinted in
    the picker and the sidebar. Reset either one to go back to the default.
  - **Binary path**: the executable to run instead of the one found on PATH.
    Leave it empty to look it up on PATH; a leading `~` is expanded.
  - **Launch arguments**: extra arguments, one per line. Credentials belong in
    environment variables, not here.
  - **Environment**: variables passed to the agent when it starts. Names use
    letters, digits and underscores. Mark a variable **Sensitive** to store its
    value encrypted on this machine, with the operating system's secure storage.
    A stored value is never shown again; type a new one to replace it. Where
    secure storage is unavailable, sensitive variables cannot be saved.
  - **Models**: the models the agent lists. Show or hide each one, favourite the
    ones to pin first, move rows up or down, and add custom model names the
    agent does not list yet. The agent's own list stays authoritative for
    everything else.
  - **Status**: ready, needs attention or not installed, with the version,
    sign-in state and when it was last checked. **Refresh** re-detects every
    agent and re-reads its status.
  - **Updates**: the installed version against the latest one. **Check** looks up
    the latest version for the way that agent was installed. **Update now** runs the update when
    Watchtower can run it for that installation. Otherwise the manual update
    command is shown, with a copy button. **Check for updates** and **Update all**
    do the same for every agent at once.
  - **Setup** (Antigravity only): runs Google's Antigravity CLI from this
    computer. It must be recent enough to serve ACP. The page gives Google's
    install command and `agy update` to copy into a terminal, and signs the agent in with an account
    separate from the one in your terminal. The account shown is what the agent
    answers. After a sign-out elsewhere, **Refresh** asks it again. A copy that an earlier version of
    Watchtower downloaded keeps working until you install the CLI. After that you
    can delete `harnesses/antigravity-runtime` in Watchtower's data folder.
  - **Reset to defaults** clears the name, colour, binary path, arguments,
    variables and model choices of that agent, after a confirmation. Chats are
    never deleted.
