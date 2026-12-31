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
   dismissal of a proposal, and no other command of the Workspace.
4. **Only what it shows in full is answered there.** A command, a read of named files or a web address can be approved
   when it is short. Every other tool names what it does without its arguments, so it is approved in the chat. So are
   texts with invisible characters. A question is answered there when it is one, short and with a single choice.
5. **News are counted from when the user left.** Chats that ended or failed before the app window was hidden are not
   shown. The main process owns that time, so both windows agree, and hiding the orb does not change it.
6. **The item on screen stays in place.** A more urgent one joins the list and never slides under the pointer. When an
   item leaves, the next one ignores clicks for half a second.
7. **The orb moves once.** The mascot plays its act when the reason or the number changes, then holds its pose. A loop
   would redraw the desktop for as long as the orb is shown.

## Consequences

- With Director on, a failed chat shows Director's proposal in place of the failure.
- The panel opens on spend when nothing needs the user.
- The workspace takes one answer for each request. When one may not have arrived, the panel sends the user to the chat.
