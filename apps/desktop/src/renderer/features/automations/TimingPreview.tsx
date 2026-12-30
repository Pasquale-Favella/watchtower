import { timingInWords } from '@watchtower/shared/schedule-words'

import { Button } from '@/renderer/components/ui/button'
import { useSettled } from '@/renderer/platform/hooks/use-settled'

import { nearTimes } from './automation-status.js'
import { nextStarts, type ReadTiming } from './timing-draft.js'

/** Long enough that a screen reader hears the result and not every key. */
const ANNOUNCE_AFTER_MS = 800

export interface PreviewContext {
  readonly now: number
  /** The next start already planned, when the timing is still the saved one. */
  readonly plannedAt: number | null
  readonly paused: boolean
  /** The timing is the saved one and its only time has passed, which is no mistake. */
  readonly finished: boolean
}

function startsLine(starts: ReadonlyArray<number>, { now, paused, finished }: PreviewContext): string | null {
  if (finished) return 'This time has passed. Pick a later one to run it again.'
  if (starts.length === 0) return null
  const label = paused ? 'Paused. When turned on:' : starts.length === 1 ? 'Runs' : 'Next runs:'
  return `${label} ${nearTimes(starts, now)}`
}

export function TimingPreview({
  id,
  timing,
  context,
  unfinished = false,
  suggestion,
  onUse,
}: {
  /** The words get this id and the next starts `<id>-next`, to describe the inputs. */
  readonly id: string
  readonly timing: ReadTiming
  readonly context: PreviewContext
  /** The user is still typing: what is missing is a hint, not an error. */
  readonly unfinished?: boolean
  readonly suggestion?: string | undefined
  readonly onUse?: (suggestion: string) => void
}) {
  const valid = timing._tag !== 'problem'
  const starts = valid ? nextStarts(timing, context.now, context.plannedAt) : []
  const passed = timing._tag === 'once' && starts.length === 0 && !context.finished
  const works = valid && !passed
  const text = !valid
    ? timing.message
    : passed
      ? 'That time has already passed. Pick a later one.'
      : timingInWords(timing)
  const next = startsLine(starts, context)
  const spoken = [text, next, suggestion && `Suggestion: ${suggestion}`].filter(Boolean).join(' ')
  const announced = useSettled(spoken, ANNOUNCE_AFTER_MS)
  return (
    <div className="bg-muted/40 flex min-h-15 flex-col justify-center gap-1 rounded-lg border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p id={id} className={works ? 'font-medium' : unfinished ? 'text-muted-foreground' : 'text-destructive'}>
          {text}
        </p>
        {suggestion !== undefined && (
          // Keeping the focus in the input also keeps the layout still under the pointer.
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={event => event.preventDefault()}
            onClick={() => onUse?.(suggestion)}
          >
            Use <code>{suggestion}</code>
          </Button>
        )}
      </div>
      <p id={`${id}-next`} className="text-muted-foreground text-xs tabular-nums empty:hidden">
        {next}
      </p>
      <p role="status" className="sr-only">
        {announced}
      </p>
    </div>
  )
}
