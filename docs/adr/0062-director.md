# Director moves stopped chats on for the user

Status: accepted
Amends: [ADR 0044](0044-agent-started-delegated-tasks.md) and [ADR 0051](0051-chat-references-and-chat-messages.md) (the
hold rule and the access mode of a message between chats).
Amended by: [ADR 0064](0064-director-answers-alone.md) (point 10, in Autonomous).
Related: ADR 0045 (hidden Coach project), ADR 0052 (outbox).

## Context

Several chats often wait at the same time for an answer the user would give without thinking: "go on", "yes, run the
tests". An agent can write that answer, but no existing channel fits. A chat message says it does not come from the
user, never exceeds its sender's access mode, and waits for the user when the last Run failed, which is one of the cases
worth moving on.

## Decision

1. **Director is an agent in one persistent chat** under a hidden **Director project**, built like the Coach project. The
   chat survives a restart, and only an archived one makes room for another. It receives no orchestration tools.
2. **Only chosen Projects.** Director looks at no chat outside the Projects the user picked. None is picked at first.
3. **The store reads facts, a pure rule picks.** `listDirectorChats` returns the facts of each chat in one read, and
   `directorSkip` decides whether it is a stopped chat. When none is, no agent starts and no token is spent.
4. **One proposal per stopped Run.** A proposal records the outcome, the reason and the draft. The Run it answers
   identifies it, so a newer Run, a queued message or an archived chat makes it expire, and a dismissed one is not
   proposed again for the same Run.
5. **Approval and delivery commit together.** Approving settles the proposal, queues its message and owes a
   `followUp.pump` through the outbox, in one transaction. A crash or a second click delivers the message once.
6. **A Director message carries the user's authority.** It has its own origin, `director`, and records the proposal and
   who approved it. The receiving agent reads a one-line note that says so.
   - Its Run uses the access mode the target chat last had, not the narrower of two (ADR 0051 §5). It cannot be
     broader, because the store reads it from the last Run when it queues the message.
   - It continues a chat whose last Run is `failed` (ADR 0044, ADR 0051 §4). An `interrupted`, `uncertain` or
     `recoveryRequired` Run still waits for the user: the first was cut short by a stop or by the app closing, and the
     others may have work that nobody confirmed. A turn that completed or failed after the user pressed Stop counts as
     stopped by the user. One that did so while the app was closing does not.
7. **Lessons stay local.** Lessons, proposals and settings live in the Workspace store and reach a provider only inside
   Director's own prompt.
8. **Limits on risky actions are instructions, not code.** The instructions are a setting the user can edit. By default
   they leave deploys, merges, deletions and the like to the user, and a lesson can change that. The access mode of the
   target chat still applies.
9. **Its tools belong to one Run.** A Run in the Director project gets the `watchtower-director` endpoint and no other.
   Its tools read chats of the chosen Projects, propose, and save lessons, so no harness asks for approval to use them.
   They change nothing on disk, and Director's own Runs use the default access mode.
10. **A check proposes, only the user orders.** A check starts a Run whose id says so. The tools that send, dismiss or
    save a lesson refuse such a Run, because what it read in a chat may ask for them. In a Run the user's own message
    started, Director sends at once even in Learning: the order is the user's.
11. **One agent choice for checks and chat.** The choice lives in Director's settings, so a check can use it with no
    window open, and picking an agent there does not change the one remembered for new chats.

## Consequences

- A message Director writes can start work in the target chat with the access that chat already had. A wrong approval is
  as costly as the same words typed by the user.
- The instructions of point 8 can be ignored by a model. The user accepts this in exchange for limits they can change.
- The message table is rebuilt once to admit the new origin.
