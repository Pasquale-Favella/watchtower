# Schedules start work at a due time through the outbox

Status: accepted
Related: ADR 0052 (outbox), ADR 0062 (Director).

## Context

Director checks chats by itself every so often, and the user will want to start other work at a chosen time. The timers
the app has serve one feature each and live in memory, so none survives a restart or says what it did.

## Decision

1. **A schedule is stored data**: a timing, an action, whether it is enabled, and the next due time. It lives in the
   Workspace store, on this computer only.
2. **Three timings.** An interval, one moment, and a cron expression with the five usual fields, read in the computer's
   time zone. Any friendlier choice, such as "every weekday at 9", is an editor for a cron expression, so one set of
   rules decides every due time. An expression that never matches is refused.
3. **Pure rules in core decide.** `nextDueAt` and `planDue` take the clock and the time zone as arguments. An interval
   counts from its due time, so a late start does not drift.
4. **Missed times.** However many intervals passed while the app was closed or the computer asleep, one start covers
   them. A cron or single time reached more than 10 minutes late is recorded as skipped: the user chose the hour. So is
   one claimed in time whose start waited longer than that, because the app was quit in between.
5. **The claim is one transaction.** It checks the revision and the due time, records the run, arms the next due time
   and owes `schedule.run` through the outbox. Two passes cannot start the same due time, and a crash loses none.
6. **An edit wins.** Changing the timing, the action or the enabled state raises the revision, and a start still waiting
   from an older revision does nothing. A save that changes none of them keeps the due time.
7. **No overlap.** A due time that finds the previous start still owed is skipped and recorded. The delivery
   is asked for again until it succeeds, so a start nobody took never blocks the later ones.
8. **The scheduler does no work itself.** It sleeps until the nearest due time, reading the clock at least once a minute
   because a sleeping computer makes a long timer late. It reads the store only on a wake or a due time, and with no
   enabled schedule no timer runs. The execution owner opens only when a start is owed, and the first pass waits one
   minute after the Workspace opens. A start claimed before the app quit is owed already, so it is delivered as the
   Workspace opens.
9. **Actions are typed.** `schedule.run` calls the handler of the action's tag. A handler is idempotent on the run id and
   says whether an earlier delivery already started an agent, which counts even when the start is late or edited,
   and a failure is recorded, not retried: the next due time tries again. The last 50 runs of each schedule are kept.
10. **Director's check is the first action.** Its schedule is saved in the transaction that saves Director's settings,
    and it is enabled only with a mode, an agent and a Project. The Run it starts takes its id from the schedule run.
    A turn is covered by at most two automatic checks, so a check that records nothing is not paid for at every due time.
    A check whose Run failed does not count, because it usually read nothing. The least tried chats come first,
    failed checks included.
11. **The clock can move.** After the clock goes back or the time zone changes, an interval never waits longer than its
    length and a cron is computed again. A fixed time that a new time zone jumps over does not start that day.

## Consequences

- Nothing runs while the app is quit. With its windows closed it keeps running in the tray, and so do schedules.
- A cron expression that repeats within the hour does not run in the hour the clock repeats in autumn. One with a fixed
  time runs once on both clock changes.
