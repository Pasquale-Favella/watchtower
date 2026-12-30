# Director can answer alone, within a limit

Status: accepted
Amends: [ADR 0062](0062-director.md) point 10.

## Context

Once the lessons fit, approving each reply is work without a decision in it. Sending alone removes the one step where a
person looks, and two agents that answer each other can go on forever.

## Decision

1. **Autonomous is a mode the user picks.** Nothing turns it on by itself. Review shows how many of the last replies the
   user approved unchanged, to help the choice.
2. **A check still only proposes.** In Autonomous the service sends a `message` or `retry` proposal as soon as it is
   recorded, through the same approval and outbox as a click, with `director` as the approver. In a turn the user
   started, a proposal always waits. The tools that send on an order, dismiss, or save, change or forget a lesson
   refuse a check.
3. **At most 3 in a row.** The store counts the messages Director sent to a chat by itself since the user last wrote or
   approved there. At 3, the next proposal waits in Review.
4. **The chat is read again before sending.** A chat that moved on, was archived or left the chosen Projects gets
   nothing.
5. **A retry repeats the failed prompt.** It queues the prompt and attachments of the failed Run with a note that says
   so, and only while that Run is still the last one. A native command is repeated without the note, because it must
   come first. The message keeps its original sender, so another agent's words never become the user's.
6. **Every proposal keeps its lesson and its result.** Director names the lesson it applied, and Activity joins the Run
   its message started.

## Consequences

- A wrong reply can start work before the user sees it. Activity shows it, and a lesson corrects the next one.
- The limit is code; what Director may answer is still an instruction (ADR 0062 point 8).
