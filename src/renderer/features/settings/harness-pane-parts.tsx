import { Eye, EyeOff, RotateCcw } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Textarea } from '@/renderer/components/ui/textarea'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { HarnessIcon } from '@/renderer/features/coach-skills/harness-icon'
import { cn } from '@/renderer/shared/lib/utils'
import type { HarnessDriver } from '@/shared/schemas/harness-drivers.js'

import { useDraft } from './harness-pane-hooks'
import type { HarnessTone } from './harness-state'
import { HARNESS_TONE_LABELS, maskEmail, splitAuthEmail } from './harness-state'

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

/** The driver glyph with a small badge in the instance's accent colour (when it has one). */
export function InstanceIcon({
  driver,
  accentColor,
  iconUrl,
  className,
}: {
  readonly driver: HarnessDriver
  readonly accentColor: string | null
  readonly iconUrl?: string | null
  readonly className?: string
}) {
  return (
    <span className={cn('relative flex size-5 shrink-0 items-center justify-center', className)}>
      <HarnessIcon kind={driver} iconUrl={iconUrl} className="text-foreground/80 size-4" />
      {accentColor && (
        <span
          aria-hidden="true"
          data-accent-badge
          className="ring-background absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2"
          style={{ background: accentColor }}
        />
      )}
    </span>
  )
}

/** Text that may name an email address: the address is masked until the user asks to see it. */
export function MaskedEmailText({ text, className }: { readonly text: string; readonly className?: string }) {
  const [revealed, setRevealed] = useState(false)
  const email = splitAuthEmail(text)
  if (email === null) return <>{text}</>
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-1', className)}>
      {email.prefix}
      <span>{revealed ? email.email : maskEmail(email.email)}</span>
      {email.suffix}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={revealed ? 'Hide email address' : 'Show email address'}
        aria-pressed={revealed}
        onClick={() => setRevealed(shown => !shown)}
      >
        {revealed ? <EyeOff /> : <Eye />}
      </Button>
    </span>
  )
}

/** An icon button that asks in a dialog before it runs a destructive or hard-to-undo action. */
export function ConfirmIconButton({
  icon,
  label,
  title,
  description,
  confirmLabel,
  tone = 'destructive',
  disabled,
  onConfirm,
}: {
  readonly icon: ReactNode
  /** Accessible name and tooltip of the button. */
  readonly label: string
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  readonly tone?: 'destructive' | 'default'
  readonly disabled?: boolean
  readonly onConfirm: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <TextTooltip
        label={label}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            onClick={() => setOpen(true)}
          >
            {icon}
          </Button>
        }
      />
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={tone === 'destructive' ? 'destructive' : 'default'}
              onClick={() => {
                setOpen(false)
                onConfirm()
              }}
            >
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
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

/** A read-only label and value row of a settings card. */
export function InfoRow({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-3 py-2">
      <span className="text-foreground text-[12.5px] font-medium">{label}</span>
      <span className="text-muted-foreground min-w-0 text-right text-[11.5px] break-words">{children}</span>
    </div>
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
          {description ? <div className="text-muted-foreground text-[11px]">{description}</div> : null}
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
      size="sm"
      className={className}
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

/** A multi-line draft that saves on blur; used for launch arguments, one per line. Escape reverts. */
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
    <Textarea
      id={id}
      rows={2}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      className="min-h-0 font-mono text-[12px] md:text-[12px]"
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
