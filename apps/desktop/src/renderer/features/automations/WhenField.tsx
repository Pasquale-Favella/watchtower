import { CalendarIcon } from 'lucide-react'
import { useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Calendar } from '@/renderer/components/ui/calendar'
import { Input } from '@/renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/renderer/components/ui/toggle-group'
import { localDateKey } from '@/renderer/platform/lib/local-time'

import { CronField } from './CronField.js'
import {
  editTiming,
  type IntervalUnit,
  readTiming,
  type TimingDraft,
  type TimingMode,
  UNIT_MINUTES,
} from './timing-draft.js'
import { type PreviewContext, TimingPreview } from './TimingPreview.js'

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

interface TimingFieldProps {
  readonly draft: TimingDraft
  readonly onChange: (change: Partial<TimingDraft>) => void
}

export function WhenField({
  draft,
  onChange,
  preview,
}: {
  readonly draft: TimingDraft
  readonly onChange: (draft: TimingDraft) => void
  readonly preview: PreviewContext
}) {
  const change = (values: Partial<TimingDraft>) => onChange(editTiming(draft, values))
  return (
    <div className="flex flex-col gap-3">
      <SegTabs
        aria-label="When it starts"
        options={MODES}
        value={draft.mode}
        onChange={mode => change({ mode: mode as TimingMode })}
      />
      {draft.mode === 'cron' ? (
        <CronField value={draft.cron} preview={preview} onChange={cron => change({ cron })} />
      ) : (
        <>
          {draft.mode === 'interval' && <IntervalField draft={draft} onChange={change} />}
          {draft.mode === 'daily' && <DailyField draft={draft} onChange={change} />}
          {draft.mode === 'once' && <OnceField draft={draft} now={preview.now} onChange={change} />}
          <TimingPreview id={PREVIEW_ID} timing={readTiming(draft)} context={preview} />
        </>
      )}
    </div>
  )
}

function IntervalField({ draft, onChange }: TimingFieldProps) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground">Every</span>
      <Input
        type="number"
        min={1}
        aria-label="Number"
        aria-describedby={`${PREVIEW_ID} ${PREVIEW_ID}-next`}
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
        aria-describedby={`${PREVIEW_ID} ${PREVIEW_ID}-next`}
        className="w-32 tabular-nums"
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

function OnceField({ draft, now, onChange }: TimingFieldProps & { readonly now: number }) {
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
            disabled={{ before: new Date(now) }}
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
        aria-describedby={`${PREVIEW_ID} ${PREVIEW_ID}-next`}
        className="w-32 tabular-nums"
        value={draft.onceTime}
        onChange={event => onChange({ onceTime: event.target.value })}
      />
    </div>
  )
}

const longDate = (date: Date) =>
  date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
