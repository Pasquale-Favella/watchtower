# Director suggests lessons from what the user wrote

Status: accepted
Related: [ADR 0062](0062-director.md), [ADR 0064](0064-director-answers-alone.md).

## Context

A lesson has to be taught by hand. The user already states the same preferences again and again in their chats, and an
agent can find them. A wrong rule is worse than a missing one, because in Autonomous it sends messages nobody reads
first.

## Decision

1. **Only a click starts a reading.** It runs as a turn in Director's chat, with two tools that work in that turn only:
   one reads the messages, one hands in the habits. A reading cannot send, save a lesson or schedule work.
2. **Nothing becomes a lesson without a yes.** A habit is stored as a suggestion. The approval and the lesson are saved
   in one transaction, and the user can change the text and the scope first.
3. **Only the user's words count.** The store returns messages the user typed in the followed Projects. It leaves out
   agents, other chats, delegated tasks, automations and messages Director drafted.
4. **The code proves a habit, not the agent.** The agent names the messages. A pure rule keeps the habit only when they
   exist, lie in the range of this reading and come from two chats or more. A quote the user did not write is replaced
   by one of those messages.
5. **No duplicates.** The code drops a habit that says what a lesson, a paused lesson, a rejected suggestion or another
   habit of the same reading says, ignoring case and punctuation, when that rule already covers its scope. The agent
   gets the same lists, to leave out the same rule in other words. A habit close to a lesson is shown next to it, and
   the user replaces the lesson, keeps both or rejects. Replacing is offered only when the new rule applies wherever the
   old one did, so no project loses a rule unseen.
6. **Each reading continues from the last.** It stores the range it covers per Project as event sequences. Only a
   finished one moves the next forward, so a failed one loses nothing.
7. **Bounded cost.** One reading covers the latest 300 messages, 20 per chat and 300 characters each, and returns 8
   suggestions at most. A new one waits until those are answered.

## Consequences

- A habit said once before a reading and once after it is not found.
- Messages beyond the bounds of a reading are not read later.
- A rejected rule in other words depends on the agent to leave it out. The user can only be asked again, never
  overruled.
