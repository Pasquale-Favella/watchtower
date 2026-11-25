import { RotateCcw } from 'lucide-react'
import { type ReactNode, useRef } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { HarnessIcon } from '@/renderer/features/coach-skills/harness-icon'
import { cn } from '@/renderer/shared/lib/utils'

import { useDraft } from './harness-pane-hooks'
import type { HarnessTone } from './harness-state'
import { HARNESS_TONE_LABELS } from './harness-state'

const TONE_CLASSES: Record<HarnessTone, string> = {
  ready: 'bg-emerald-500',
  warning: 'bg-amber-500',
  error: 'bg-destructive',
  disabled: 'bg-muted-foreground/50',
  pending: 'animate-pulse bg-muted-foreground/60',
  'not-installed': 'border-muted-foreground/50 border bg-transparent',
}

export function ToneDot({ tone, className }: { readonly tone: HarnessTone; readonly className?: string }) {
  return (
    <span
      role="img"
      aria-label={HARNESS_TONE_LABELS[tone]}
      className={cn('inline-block size-2 shrink-0 rounded-full', TONE_CLASSES[tone], className)}
    />
  )
}

export function KindIcon({ kind, accentColor }: { readonly kind: string; readonly accentColor: string | null }) {
  return (
    <span
      className="text-muted-foreground flex size-5 shrink-0 items-center justify-center"
      style={accentColor ? { color: accentColor } : undefined}
    >
      <HarnessIcon kind={kind} className="size-4" />
    </span>
  )
}

export function Section({
  title,
  action,
  children,
}: {
  readonly title: string
  readonly action?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-[10.5px] font-semibold tracking-[0.05em] uppercase">{title}</h3>
        {action}
      </div>
      <div className="border-border divide-border flex flex-col divide-y rounded-lg border">{children}</div>
    </section>
  )
}

export function ResetButton({ label, onReset }: { readonly label: string; readonly onReset: () => void }) {
  return (
    <TextTooltip
      label="Reset to default"
      trigger={
        <Button type="button" variant="ghost" size="icon-xs" aria-label={label} onClick={onReset}>
          <RotateCcw />
        </Button>
      }
    />
  )
}

/** A label with a muted description on the left and its control on the right. */
export function SettingRow({
  id,
  label,
  description,
  control,
  onReset,
  resetLabel,
  stacked = false,
}: {
  readonly id: string
  readonly label: string
  readonly description?: ReactNode
  readonly control: ReactNode
  readonly onReset?: (() => void) | undefined
  readonly resetLabel?: string
  /** Control below the text instead of beside it, for wide inputs. */
  readonly stacked?: boolean
}) {
  return (
    <div className={cn('flex gap-3 px-3 py-2.5', stacked ? 'flex-col' : 'items-start justify-between gap-4')}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <label htmlFor={id} className="text-foreground text-[12.5px] font-medium">
            {label}
          </label>
          {description && <div className="text-muted-foreground text-[11px]">{description}</div>}
        </div>
        {stacked && onReset && <ResetButton label={resetLabel ?? `Reset ${label}`} onReset={onReset} />}
      </div>
      <div className={cn('flex items-center gap-1.5', stacked ? 'w-full' : 'shrink-0')}>
        {!stacked && onReset && <ResetButton label={resetLabel ?? `Reset ${label}`} onReset={onReset} />}
        {control}
      </div>
    </div>
  )
}

export function InlineError({ message }: { readonly message: string | null }) {
  if (!message) return null
  return (
    <p role="alert" className="text-destructive px-3 py-2 text-[11px]">
      {message}
    </p>
  )
}

/** Text input that edits a local draft and saves on blur or Enter; Escape reverts. */
export function DraftInput({
  id,
  value,
  placeholder,
  disabled,
  invalid,
  onCommit,
  'aria-label': ariaLabel,
  className,
}: {
  readonly id: string
  readonly value: string
  readonly placeholder?: string | undefined
  readonly disabled?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly onCommit: (value: string) => void
  readonly 'aria-label'?: string | undefined
  readonly className?: string | undefined
}) {
  const [draft, setDraft] = useDraft(value)
  // The draft last handed to onCommit during this focus. Enter commits and then the blur it causes would repeat the
  // same save, because the saved value only follows once the first save returned.
  const committed = useRef<string | null>(null)
  const commit = (force: boolean) => {
    if (draft === value || (!force && committed.current === draft)) return
    committed.current = draft
    onCommit(draft)
  }
  return (
    <Input
      id={id}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      className={cn('h-7 text-[12.5px] md:text-[12.5px]', className)}
      onChange={event => {
        committed.current = null
        setDraft(event.target.value)
      }}
      onFocus={() => {
        committed.current = null
      }}
      onBlur={() => commit(false)}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(true)
        } else if (event.key === 'Escape') {
          committed.current = null
          setDraft(value)
        }
      }}
    />
  )
}

/** A multi-line draft that saves on blur; used for launch arguments, one per line. */
export function DraftTextarea({
  id,
  value,
  placeholder,
  disabled,
  invalid,
  onCommit,
}: {
  readonly id: string
  readonly value: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly invalid?: boolean
  readonly onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useDraft(value)
  return (
    <textarea
      id={id}
      rows={2}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      className="border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30 w-full resize-y rounded-lg border bg-transparent px-2.5 py-1.5 font-mono text-[12px] outline-none focus-visible:ring-3 disabled:opacity-50"
      onChange={event => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft)
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') setDraft(value)
      }}
    />
  )
}
