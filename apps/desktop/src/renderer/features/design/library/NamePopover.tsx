import { type ReactElement, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import { Input } from '@/renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'

import { NAME_MAX_CHARS, nameFrom, nameProblem } from './token-changes'

/** Asks for a name that CSS can hold, and shows the one it makes of what the user types. Any name will do when `free`. */
export function NamePopover({
  trigger,
  title,
  placeholder,
  action,
  taken,
  free,
  onName,
}: {
  readonly trigger: ReactElement
  readonly title: string
  readonly placeholder: string
  readonly action: string
  readonly taken: readonly string[]
  readonly free?: boolean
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
          {...(free && { free })}
          onName={name => {
            setOpen(false)
            onName(name)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** Asks for another name. Mount it only while open. */
export function NameDialog({
  title,
  name,
  taken,
  free,
  onName,
  onClose,
}: {
  readonly title: string
  readonly name: string
  readonly taken: readonly string[]
  readonly free?: boolean
  readonly onName: (name: string) => void
  readonly onClose: () => void
}) {
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <NameForm
          title="Name"
          placeholder={name}
          action="Rename"
          initial={name}
          taken={taken.filter(other => other !== name)}
          {...(free && { free })}
          onName={next => {
            onClose()
            if (next !== name) onName(next)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

export function NameForm({
  title,
  placeholder,
  action,
  taken,
  initial = '',
  autoFocus = true,
  free = false,
  onName,
}: {
  readonly title: string
  readonly placeholder: string
  readonly action: string
  readonly taken: readonly string[]
  readonly initial?: string
  readonly autoFocus?: boolean
  readonly free?: boolean
  readonly onName: (name: string) => void
}) {
  const [text, setText] = useState(initial)
  const name = free ? text.trim() : nameFrom(text)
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
        maxLength={NAME_MAX_CHARS}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setText(event.currentTarget.value)}
      />
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs">
        <span role="status" className={problem ? 'text-destructive' : 'text-muted-foreground truncate'}>
          {problem ?? (!free && name !== text && name !== '' ? `Saved as ${name}` : '')}
        </span>
        <Button type="submit" size="xs" disabled={name === '' || problem !== null}>
          {action}
        </Button>
      </div>
    </form>
  )
}
