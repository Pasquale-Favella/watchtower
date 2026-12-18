# Two-way delegation: a Delegated Task reports to its parent while it works

Status: accepted
Related: ADR 0039 (steer and queue intents), ADR 0044 (Delegated Tasks and wakes), ADR 0051 (chat messages between
agents), ADR 0052 (Effect outbox).

## Context

A Delegation was one-way. The parent started a Delegated Task with `delegation_start` and could steer or answer it
with `delegation_send`, but the Delegated Task received no orchestration tools: it could only finish, and its result
reached the parent through the settlement wake. A delegate could not report progress, share an intermediate result or
ask a question while it worked. In the other direction `delegation_send` always tried a native steer, so a delegate
whose harness cannot steer refused any message until it settled.

## Decision

1. **A delegate reports with a chat message to its parent.** A Delegated Task's orchestrator endpoint offers
   `chat_send`, `chat_wait` and `chat_read` and nothing else, and they reach only the chat that started it, named
   `parent` (or by the parent's id). `chat_list`, any other chat and the delegation tools stay closed to it. The
   message takes the ADR 0051 path unchanged: it steers the parent's running turn when the parent's session declares
   steering, otherwise it joins the parent's follow-up queue, where the usual hold rule starts a turn for an idle chat
   whose last Run completed and holds it otherwise.
2. **The sender names the Delegation.** The chat message sender gains an optional `delegation` (`id`, `from:
delegate | parent`), a stored-format addition. The parent's agent reads a note naming its delegated task and telling
   it to answer with `delegation_send`; the delegate's agent reads a note telling it to answer with `chat_send` to
   `parent`. The timeline keeps the chat message renderer: the sender chip opens the other side and is labelled
   "delegated task" or "parent chat".
3. **The parent answers with `delegation_send`, by the delegate's harness.** An open question is answered natively as
   before. Otherwise a running delegate whose session does not declare that it cannot steer is steered, with the parent
   as the steer's chat sender. A delegate that cannot steer, or whose Run has not started yet, gets the message on its
   follow-up queue. A settled delegate is resumed, as before.
4. **A queued message continues the Delegation.** When a child Run completes while a parent message for its
   Delegation waits in the child's queue (not held), the coordinator does not settle: the queue promotes that message,
   and the store hands the Delegation to the promoted Run in the promotion transaction. Settlement, its result and its
   single wake come from the last child Run. A child Run that ends any other way settles as before and drops the
   parent's queued messages, which would otherwise start a Run no Delegation follows.
5. **Either side can block for the answer.** `chat_wait` between a parent and its delegate (either direction) ends
   when the other side's turn ends, as in ADR 0051, or as soon as the other side has messaged the caller after the
   caller's latest message to it. That reply is returned to the caller; if it was still queued for the caller, the wait
   takes it off the queue so it does not start another turn. The wait still never polls: steers commit events, and a
   queued message signals the waiters of its target chat.
6. **Chains stay bounded by the ADR 0051 hop limit.** A message's hop is one past the highest hop among the chat
   messages that reached the sending Run (the one that started it and any steered into it), so progress reports alone
   stay at hop 1 and only an exchange raises it. `chat_send` past `CHAT_MESSAGE_MAX_HOPS` is refused with
   `hop-limit`, and `delegation_send` past it with `limit-exceeded` (an answer to a native question is exempt).
   Reports are chat messages, never wakes: the settlement wake is still owed once per settlement.

## Consequences

- The parent learns about a long delegate's progress without polling, and a delegate can ask instead of guessing.
- A resume of a settled delegate still starts at hop 0, and every settlement still owes a wake, so a parent that keeps
  resuming its delegate on each wake is bounded only by its own judgement, as before this change.
- If the promotion of a queued parent message fails before its Run is written, the follow-up is held and the
  Delegation stays unsettled on its completed Run until owner recovery or a cancel settles it.

## Considered options

- A dedicated `delegation_report` tool: a second messaging path with its own delivery and hop rules, where
  `chat_send` to `parent` already has both.
- Reporting through extra wakes: a wake is a settlement's delivery and recovery contract; intermediate wakes would
  duplicate it and blur "exactly once".
- Settling on each child Run and resuming for a queued message: the reopen needs a live parent Run and would wake the
  parent once per Run.
