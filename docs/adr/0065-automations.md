# Automations start an agent on a schedule

Status: accepted
Related: [ADR 0062](0062-director.md), [ADR 0063](0063-schedules.md).

## Context

Schedules start Director's check. The user has repeated work of their own, and wants to write it in a form or by asking
Director.

## Decision

1. **An automation is a prompt with a schedule.** It holds a name, a prompt, a Project, an agent, an access mode and
   where it runs. It shares its id with its schedule, and one transaction saves both.
2. **One set of commands.** The page and Director's tools call the same commands, so both follow the same rules.
3. **It never waits for a second turn.** While the chat of its last start is still at work or waits for the user, the
   next due time is skipped and recorded. Work cannot pile up while the user is away.
4. **Three places to run.** A new chat each time, one chat that remembers, or one chat where the agent starts without the
   earlier messages. The chat that remembers starts a fresh session after two launches in a row failed, because a session
   that no longer loads would fail at every start. A new chat that got no agent is archived.
5. **It has its own access mode**, chosen in the form and never raised by itself. An agent that asks for permission waits
   in its chat.
6. **Director writes only when the user asks.** Its automation tools refuse an automatic check, so the text of another
   chat cannot schedule work. The same call repeated in one turn adds nothing. One written by Director takes
   Director's agent and the safest access mode, and the chat shows it as a card.
7. **Fixed times are cron.** The Daily form writes a cron expression, and the form opens as Daily when an expression says
   no more than a time and some weekdays.
8. **Words come from the parsed expression**, not from its text, so the preview says when it really starts. An error names
   the field and, when one fix is obvious, offers it.

## Consequences

- A same-chat automation grows one chat without a limit of ours; the agent compacts it.
- The user may write in the chat of an automation, and the next start waits for that turn too.
