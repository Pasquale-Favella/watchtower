import { timingInWords } from '@watchtower/shared/schedule-words'
import type { ReactNode } from 'react'

import { nearTimes } from './automation-status.js'
import { nextStarts, type ReadTiming } from './timing-draft.js'
import { useSettled } from './use-settled.js'

/** Long enough that a screen reader hears the result and not every key. */
const ANNOUNCE_AFTER_MS = 800

export interface PreviewContext {
  readonly now: number
  /** The next start already planned, when the timing is still the saved one. */
  readonly plannedAt: number | null
  readonly paused: boolean
}

export function TimingPreview({
  id,
  timing,
  context: { now, plannedAt, paused },
  unfinished = false,
  children,
}: {
  readonly id: string
  readonly timing: ReadTiming
  readonly context: PreviewContext
  /** The user is still typing: what is missing is a hint, not an error. */
  readonly unfinished?: boolean
  readonly children?: ReactNode
}) {
  const starts = timing._tag === 'problem' ? [] : nextStarts(timing, now, plannedAt)
  const passed = timing._tag === 'once' && starts.length === 0
  const problem =
    timing._tag === 'problem' ? timing.message : passed ? 'That time has already passed. Pick a later one.' : null
  const text = problem ?? (timing._tag === 'problem' ? '' : timingInWords(timing))
  const announced = useSettled(text, ANNOUNCE_AFTER_MS)
  const startsLabel = paused ? 'Paused. When turned on:' : starts.length === 1 ? 'Runs' : 'Next runs:'
  return (
    <div className="bg-muted/40 flex min-h-15 flex-col justify-center gap-1 rounded-lg border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p
          id={id}
          className={problem === null ? 'font-medium' : unfinished ? 'text-muted-foreground' : 'text-destructive'}
        >
          {text}
        </p>
        {children}
      </div>
      {starts.length > 0 && (
        <p className="text-muted-foreground text-xs tabular-nums">
          {startsLabel} {nearTimes(starts, now)}
        </p>
      )}
      <p role="status" className="sr-only">
        {announced}
      </p>
    </div>
  )
}
