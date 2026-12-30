import { cronProblem } from '@watchtower/shared/cron-expression'
import { timingInWords, upcomingTimes } from '@watchtower/shared/schedule-words'
import type { ScheduleTiming } from '@watchtower/shared/schemas/schedule'
import { CalendarIcon } from 'lucide-react'
import { useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Calendar } from '@/renderer/components/ui/calendar'
import { Input } from '@/renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/renderer/components/ui/toggle-group'

import { nearTime } from './automation-status.js'
import { isUnfinished } from './cron-field.js'
import { CronField } from './CronField.js'
import {
  type IntervalUnit,
  localDateKey,
  readTiming,
  type TimingDraft,
  type TimingMode,
  UNIT_MINUTES,
  withTimingMode,
} from './timing-draft.js'

const MODES: ReadonlyArray<{ readonly value: TimingMode; readonly label: string }> = [
  { value: 'interval', label: 'Interval' },
  { value: 'daily', label: 'Daily' },
  { value: 'once', label: 'Once' },
  { value: 'cron', label: 'Cron' },
]
const WEEKDAYS = [
  { day: 1, name: 'Monday' },
  { day: 2, name: 'Tuesday' },
  { day: 3, name: 'Wednesday' },
  { day: 4, name: 'Thursday' },
  { day: 5, name: 'Friday' },
  { day: 6, name: 'Saturday' },
  { day: 0, name: 'Sunday' },
]
const PREVIEW_ID = 'automation-when-preview'
const RUNS_SHOWN = 3

interface TimingFieldProps {
  readonly draft: TimingDraft
  readonly onChange: (change: Partial<TimingDraft>) => void
}

export function WhenField({
  draft,
  onChange,
  now,
  nextDueAt,
}: {
  readonly draft: TimingDraft
  readonly onChange: (draft: TimingDraft) => void
  readonly now: number
  /** The next start already planned, when the timing is still the saved one. */
  readonly nextDueAt: number | null
}) {
  const change = (values: Partial<TimingDraft>) => onChange({ ...draft, ...values })
  return (
    <div className="flex flex-col gap-3">
      <SegTabs
        aria-label="When it starts"
        options={MODES}
        value={draft.mode}
        onChange={mode => onChange(withTimingMode(draft, mode as TimingMode))}
      />
      <TimingControls draft={draft} onChange={change} />
      <TimingPreview draft={draft} now={now} nextDueAt={nextDueAt} onUseCron={cron => change({ cron })} />
    </div>
  )
}

function TimingControls({ draft, onChange }: TimingFieldProps) {
  switch (draft.mode) {
    case 'interval':
      return <IntervalField draft={draft} onChange={onChange} />
    case 'daily':
      return <DailyField draft={draft} onChange={onChange} />
    case 'once':
      return <OnceField draft={draft} onChange={onChange} />
    case 'cron':
      return (
        <CronField
          id="automation-cron"
          value={draft.cron}
          describedBy={PREVIEW_ID}
          onChange={cron => onChange({ cron })}
        />
      )
  }
}

function IntervalField({ draft, onChange }: TimingFieldProps) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground">Every</span>
      <Input
        type="number"
        min={1}
        aria-label="Number"
        aria-describedby={PREVIEW_ID}
        className="w-20 tabular-nums"
        value={draft.every}
        onChange={event => onChange({ every: event.target.value })}
      />
      <Select value={draft.unit} onValueChange={unit => unit && onChange({ unit })}>
        <SelectTrigger aria-label="Unit" className="w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(UNIT_MINUTES) as IntervalUnit[]).map(unit => (
            <SelectItem key={unit} value={unit}>
              {unit}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function DailyField({ draft, onChange }: TimingFieldProps) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Input
        type="time"
        aria-label="Time"
        aria-describedby={PREVIEW_ID}
        className="w-28 tabular-nums"
        value={draft.time}
        onChange={event => onChange({ time: event.target.value })}
      />
      <ToggleGroup
        multiple
        variant="outline"
        size="sm"
        spacing={1}
        aria-label="Days"
        value={draft.weekdays.map(String)}
        onValueChange={days => onChange({ weekdays: days.map(Number) })}
      >
        {WEEKDAYS.map(({ day, name }) => (
          <ToggleGroupItem
            key={day}
            value={String(day)}
            aria-label={name}
            className="data-pressed:border-primary/40 data-pressed:bg-primary/15 data-pressed:text-primary px-0"
          >
            {name.charAt(0)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

function OnceField({ draft, onChange }: TimingFieldProps) {
  const [open, setOpen] = useState(false)
  const date = draft.date ? new Date(`${draft.date}T00:00`) : undefined
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              className="font-normal"
              aria-label={`Date, ${date ? longDate(date) : 'not chosen'}`}
            />
          }
        >
          <CalendarIcon className="text-muted-foreground" />
          {date ? longDate(date) : 'Choose a date'}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <Calendar
            mode="single"
            required
            autoFocus
            selected={date}
            defaultMonth={date}
            disabled={{ before: new Date() }}
            onSelect={chosen => {
              onChange({ date: localDateKey(chosen) })
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
      <Input
        type="time"
        aria-label="Time"
        aria-describedby={PREVIEW_ID}
        className="w-28 tabular-nums"
        value={draft.onceTime}
        onChange={event => onChange({ onceTime: event.target.value })}
      />
    </div>
  )
}

const longDate = (date: Date) =>
  date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })

/** An interval keeps its rhythm, so its preview continues from the start already planned. */
const nextRuns = (timing: ScheduleTiming, now: number, nextDueAt: number | null) => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return timing._tag === 'interval' && nextDueAt !== null
    ? [nextDueAt, ...upcomingTimes(timing, { now: nextDueAt, timeZone }, RUNS_SHOWN - 1)]
    : upcomingTimes(timing, { now, timeZone }, RUNS_SHOWN)
}

function TimingPreview({
  draft,
  now,
  nextDueAt,
  onUseCron,
}: {
  readonly draft: TimingDraft
  readonly now: number
  readonly nextDueAt: number | null
  readonly onUseCron: (cron: string) => void
}) {
  const timing = readTiming(draft)
  const typing = draft.mode === 'cron' && isUnfinished(draft.cron)
  const suggestion = draft.mode === 'cron' ? cronProblem(draft.cron)?.suggestion : undefined
  const runs = timing._tag === 'problem' ? [] : nextRuns(timing, now, nextDueAt)
  const passed = timing._tag === 'once' && runs.length === 0
  return (
    <div className="bg-muted/40 flex min-h-15 flex-col justify-center gap-1 rounded-lg border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p
          id={PREVIEW_ID}
          role="status"
          className={
            timing._tag !== 'problem' && !passed ? 'font-medium' : typing ? 'text-muted-foreground' : 'text-destructive'
          }
        >
          {timing._tag === 'problem'
            ? timing.message
            : passed
              ? 'That time has already passed. Pick a later one.'
              : timingInWords(timing)}
        </p>
        {suggestion !== undefined && (
          <Button type="button" variant="outline" size="xs" onClick={() => onUseCron(suggestion)}>
            Use <code>{suggestion}</code>
          </Button>
        )}
      </div>
      {runs.length > 0 && (
        <p className="text-muted-foreground text-xs tabular-nums">
          {runs.length === 1 ? 'Runs' : 'Next runs:'} {runs.map(at => nearTime(at, now)).join(', ')}
        </p>
      )}
    </div>
  )
}
