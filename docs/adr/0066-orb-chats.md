# The orb shows which chats need the user

Status: accepted
Related: [ADR 0060](0060-standalone-server-process.md), [ADR 0062](0062-director.md).

## Context

Agents work while the app window is hidden, and stop when they need an answer. The orb only showed spend, so the user
had to open the app to find out.

## Decision

1. **Two feeds.** The orb window receives counts and never the text of a chat. The panel receives the chats themselves.
   Both come from one read of the workspace store, shared by the windows, after a write that can change it.
2. **Reading starts nothing.** The feed is empty until the Workspace is in use. The orb never opens it nor starts the
   execution owner.
3. **The panel answers with the commands of the app.** Its role gains the answer to a request and the approval or
   dismissal of a proposal, and nothing else of the Workspace.
4. **Only what fits is answered there.** A file change, a long command or a form with several questions sends the user to
   the chat: nobody approves what they could not read in full.
5. **News are counted from when the user left.** Chats that ended or failed before the app window was hidden are not
   shown. The main process owns that time, so both windows agree.
6. **The item on screen stays in place.** A more urgent one joins the list and never slides under the pointer.
7. **The orb moves once.** The mascot plays its act when the reason changes, then holds its pose. A loop would redraw the
   desktop for as long as the orb is shown.

## Consequences

- With Director on, a failed chat shows Director's proposal in place of the failure.
- The panel opens on spend when nothing needs the user.
