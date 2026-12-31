import { type ReactElement, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'

import { nameFrom, nameProblem } from './token-changes'

/** Asks for a name that CSS can hold, and shows the one it makes of what the user types. */
export function NamePopover({
  trigger,
  title,
  placeholder,
  action,
  taken,
  onName,
}: {
  readonly trigger: ReactElement
  readonly title: string
  readonly placeholder: string
  readonly action: string
  readonly taken: readonly string[]
  readonly onName: (name: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent align="end" className="w-60">
        <NameForm
          title={title}
          placeholder={placeholder}
          action={action}
          taken={taken}
          onName={name => {
            setOpen(false)
            onName(name)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export function NameForm({
  title,
  placeholder,
  action,
  taken,
  initial = '',
  autoFocus = true,
  onName,
}: {
  readonly title: string
  readonly placeholder: string
  readonly action: string
  readonly taken: readonly string[]
  readonly initial?: string
  readonly autoFocus?: boolean
  readonly onName: (name: string) => void
}) {
  const [text, setText] = useState(initial)
  const name = nameFrom(text)
  const problem = text.trim() === '' ? null : nameProblem(name, taken)
  return (
    <form
      className="flex flex-col gap-2"
      action={() => {
        if (nameProblem(name, taken) === null) onName(name)
      }}
    >
      <Input
        size="sm"
        aria-label={title}
        autoFocus={autoFocus}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setText(event.currentTarget.value)}
      />
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs">
        <span role="status" className={problem ? 'text-destructive' : 'text-muted-foreground truncate'}>
          {problem ?? (name !== text && name !== '' ? `Saved as ${name}` : '')}
        </span>
        <Button type="submit" size="xs" disabled={name === '' || problem !== null}>
          {action}
        </Button>
      </div>
    </form>
  )
}
