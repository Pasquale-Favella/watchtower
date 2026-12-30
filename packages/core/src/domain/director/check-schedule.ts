import { DIRECTOR_CHECK_SCHEDULE_ID, type DirectorSettings } from '@watchtower/shared/schemas/director'
import type { SaveScheduleCommand } from '@watchtower/shared/schemas/schedule'
import * as DateTime from 'effect/DateTime'

/** Automatic checks need a mode, an agent and a Project, so an unfinished setup arms no timer. */
export function directorCheckSchedule(settings: DirectorSettings, now: number): SaveScheduleCommand {
  const enabled = settings.mode !== 'off' && settings.agent !== null && settings.projectIds.length > 0
  return {
    id: DIRECTOR_CHECK_SCHEDULE_ID,
    timing: { _tag: 'interval', minutes: settings.checkEveryMinutes },
    action: { _tag: 'director.check' },
    enabled,
    nextDueAt: enabled ? now + settings.checkEveryMinutes * 60_000 : null,
    savedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
  }
}
