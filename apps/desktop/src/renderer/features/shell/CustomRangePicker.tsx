import type { DateRange } from '@watchtower/shared/schemas/renderer'
import { CalendarIcon } from 'lucide-react'
import { useState } from 'react'
import type { DateRange as DayPickerRange } from 'react-day-picker'

import { Button } from '@/renderer/components/ui/button'
import { Calendar } from '@/renderer/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { cn } from '@/renderer/platform/lib/utils'
export type { DateRange }

/** Local date, like `localDateKey` in main, so a range compares correctly against the report's buckets. */
function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, (m ?? 1) - 1, d ?? 1)
}

export function CustomRangePicker({
  value,
  onApply,
  onClear,
}: {
  value: DateRange | null
  onApply: (range: DateRange) => void
  onClear: () => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DayPickerRange | undefined>(
    value ? { from: fromDateKey(value.since), to: fromDateKey(value.until) } : undefined,
  )

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next)
        if (next) {
          setDraft(value ? { from: fromDateKey(value.since), to: fromDateKey(value.until) } : undefined)
        }
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn('border-border h-[25px] gap-1 rounded-md px-2 text-[11px]', value && 'text-foreground')}
            aria-expanded={open}
            aria-label={value ? `${value.since} → ${value.until}` : 'Custom range'}
          >
            <CalendarIcon className="size-3" />
            <span className="hidden @2xl:inline">{value ? `${value.since} → ${value.until}` : 'Custom range'}</span>
          </Button>
        }
      />
      <PopoverContent align="end" className="w-auto p-3">
        <Calendar
          mode="range"
          numberOfMonths={2}
          defaultMonth={draft?.from}
          selected={draft}
          onSelect={range => setDraft(range)}
        />
        <div className="border-border flex justify-between gap-2 border-t pt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraft(undefined)
              onClear()
              setOpen(false)
            }}
          >
            Clear
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!draft?.from || !draft?.to}
            onClick={() => {
              if (!draft?.from || !draft?.to) return
              onApply({ since: toDateKey(draft.from), until: toDateKey(draft.to) })
              setOpen(false)
            }}
          >
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
