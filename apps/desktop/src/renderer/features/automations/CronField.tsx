import { CRON_FIELDS, type CronField as Field, cronParts, cronProblem } from '@watchtower/shared/cron-expression'
import { cronInWords } from '@watchtower/shared/schedule-words'
import { ChevronDown } from 'lucide-react'
import { useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Input } from '@/renderer/components/ui/input'
import { cn } from '@/renderer/platform/lib/utils'

import { fieldAt, fieldRange, isUnfinished, pastedCron, typeOver } from './cron-field.js'
import { readCron } from './timing-draft.js'
import { type PreviewContext, TimingPreview } from './TimingPreview.js'

const EXAMPLES = ['*/15 * * * *', '0 * * * *', '0 9-17/2 * * 1-5', '0 9 * * 1-5', '30 8 * * 1', '0 18 1 * *']

const FIELD_HELP: Record<Field, string> = {
  minute: '0 to 59',
  hour: '0 to 23',
  day: 'day of the month, 1 to 31',
  month: '1 to 12, or JAN to DEC',
  weekday: '0 to 6 from Sunday, or SUN to SAT',
}

const PREVIEW_ID = 'automation-cron-preview'
const HELP_ID = 'automation-cron-help'

export function CronField({
  value,
  preview,
  onChange,
}: {
  readonly value: string
  readonly preview: PreviewContext
  readonly onChange: (value: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [caret, setCaret] = useState(value.length)
  const [focused, setFocused] = useState(false)
  const parts = cronParts(value)
  const problem = cronProblem(value)
  const active = focused ? fieldAt(value, caret) : null
  const unfinished = focused && isUnfinished(value, active)
  const invalid = problem !== null && !unfinished
  const explained = (invalid ? problem.field : null) ?? active
  const suggestion = problem?.suggestion

  const goTo = (field: Field) => {
    if (CRON_FIELDS.indexOf(field) === parts.length && value !== '' && !value.endsWith(' '))
      typeOver(input.current, `${value} `)
    const { start, end } = fieldRange(input.current?.value ?? value, field)
    input.current?.focus()
    input.current?.setSelectionRange(start, end)
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Input
            ref={input}
            className="flex-1 font-mono text-sm tracking-wide"
            value={value}
            placeholder="0 9 * * 1-5"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="Cron expression"
            aria-invalid={invalid}
            aria-describedby={`${HELP_ID} ${PREVIEW_ID}`}
            onChange={event => {
              setCaret(event.target.selectionStart ?? event.target.value.length)
              onChange(event.target.value)
            }}
            onSelect={event => setCaret(event.currentTarget.selectionStart ?? 0)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onPaste={event => {
              const expression = pastedCron(event.clipboardData.getData('text'))
              if (expression === null) return
              event.preventDefault()
              typeOver(event.currentTarget, expression)
            }}
          />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="outline" className="font-normal" />}>
              Examples
              <ChevronDown className="text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto max-w-[calc(100vw-2rem)] min-w-72" finalFocus={input}>
              {EXAMPLES.map(example => (
                <DropdownMenuItem
                  key={example}
                  className="justify-between gap-6"
                  onClick={() => typeOver(input.current, example)}
                >
                  {cronInWords(example)}
                  <code className="text-muted-foreground shrink-0 text-xs">{example}</code>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {/* A pointer shortcut for what the arrow keys already do in the input. */}
        <div aria-hidden className="grid grid-cols-5 gap-1">
          {CRON_FIELDS.map(field => (
            <button
              key={field}
              type="button"
              tabIndex={-1}
              className={cn(
                'text-muted-foreground hover:bg-muted flex min-w-0 cursor-pointer flex-col items-center rounded-md px-1 py-1 text-[11px] leading-tight',
                active === field && 'bg-primary/10 text-primary',
                invalid && problem.field === field && 'bg-destructive/10 text-destructive',
              )}
              onMouseDown={event => event.preventDefault()}
              onClick={() => goTo(field)}
            >
              <span className="text-foreground h-4 max-w-full truncate font-mono text-xs">
                {parts[CRON_FIELDS.indexOf(field)] ?? '·'}
              </span>
              {field}
            </button>
          ))}
        </div>
        <p aria-hidden className="text-muted-foreground min-h-4 text-xs">
          {explained ? (
            <>
              <span className="text-foreground capitalize">{explained}</span>: {FIELD_HELP[explained]}. Also * any, 1,3
              a list, 1-5 a range, */2 a step.
            </>
          ) : (
            'Five fields. Use * for any value, 1,3 for a list, 1-5 for a range and */2 for a step.'
          )}
        </p>
        <p id={HELP_ID} className="sr-only">
          Five fields separated by spaces: minute, hour, day of the month, month and weekday. Use * for any value, a
          comma for a list, a dash for a range and a slash for a step. Weekdays go from 0, Sunday, to 6. Months and
          weekdays also accept names, such as JAN or MON.
        </p>
      </div>
      <TimingPreview id={PREVIEW_ID} timing={readCron(value)} context={preview} unfinished={unfinished}>
        {suggestion !== undefined && (
          // Keeping the focus in the input also keeps the layout still under the pointer.
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={event => event.preventDefault()}
            onClick={() => typeOver(input.current, suggestion)}
          >
            Use <code>{suggestion}</code>
          </Button>
        )}
      </TimingPreview>
    </div>
  )
}
