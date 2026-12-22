import { Archive, ArrowUp, ListPlus, Square } from 'lucide-react'
import { type ComponentProps, type RefObject, useId, useMemo, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { cn } from '@/renderer/platform/lib/utils'

import { DelegationStrip } from '../delegation/DelegationStrip.js'
import { PermissionsChip } from '../model-picker/permissions.js'
import type { PromptInputHandle } from '../prompt/WorkspacePromptEditor.js'
import { AgentPicker, type AgentPickerControl, type AgentPickerProps } from './AgentPicker.js'
import {
  ComposerContext,
  type ComposerContextValue,
  type ComposerMentionPolicy,
  type ComposerScope,
  useComposer,
} from './composer-context.js'
import type { NativePromptCommand, PromptAttachments, SideChatCommands } from './composer-types.js'
import { ComposerActionTooltip } from './ComposerActionHint.js'
import { ComposerInput } from './ComposerInput.js'
import { usePromptIntake } from './use-prompt-intake.js'
import { usePromptStash } from './use-prompt-stash.js'
import { CheckoutStrip } from './WorkspaceCheckoutStrip.js'

type ComposerRootProps = Omit<ComponentProps<'div'>, 'onChange' | 'onKeyDown'> & {
  readonly scope: ComposerScope
  readonly value: string
  readonly onChange: (value: string) => void
  /** Keys the editor leaves unhandled, such as Enter to send. */
  readonly onKeyDown: (event: globalThis.KeyboardEvent) => void
  readonly maxLength: number
  readonly attachments: PromptAttachments
  /** `no-files` for a chat with no folder of its own. */
  readonly mentions?: ComposerMentionPolicy
  /** Drives the editor from outside (seed, focus). */
  readonly inputRef?: RefObject<PromptInputHandle | null>
  /** Also enables `/model` and Ctrl+Shift+M. */
  readonly agentPickerRef?: RefObject<AgentPickerControl | null>
  /** Oldest first, recalled with Up and Down. */
  readonly history?: readonly string[]
  readonly nativeCommands?: readonly NativePromptCommand[]
  readonly sideChat?: SideChatCommands | undefined
  readonly reviewOwnerKey?: string | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly placeholder?: string
  readonly autoFocus?: boolean
  /** Omitted, only transient status is shown there. */
  readonly hint?: string
}

/** A chat without a folder passes `mentions="no-files"` and leaves out the checkout and delegation strips. */
function ComposerRoot({
  scope,
  value,
  onChange,
  onKeyDown,
  maxLength,
  attachments,
  mentions = 'all',
  inputRef: providedInputRef,
  agentPickerRef,
  history,
  nativeCommands,
  sideChat,
  reviewOwnerKey,
  onOpenFile,
  placeholder,
  autoFocus,
  hint,
  className,
  children,
  ...props
}: ComposerRootProps): React.JSX.Element {
  const ownInputRef = useRef<PromptInputHandle>(null)
  const inputRef = providedInputRef ?? ownInputRef
  const [error, setError] = useState<string | null>(null)
  useErrorToast('workspace:prompt-input', "Couldn't update the prompt", error)
  const intake = usePromptIntake({
    attachments,
    inputRef,
    value,
    maxLength,
    scope,
    hideFileMentions: mentions === 'no-files',
    onError: setError,
  })
  const stash = usePromptStash({ value, attachments, inputRef, working: intake.working, onError: setError })
  const hintId = useId()
  const showHint = intake.working || Boolean(hint)
  const draft = useMemo(() => ({ value, onChange, onKeyDown, maxLength }), [value, onChange, onKeyDown, maxLength])
  const describedBy = showHint ? hintId : undefined
  const stashOrRestore = stash.stashOrRestore
  // Every part reads it; a stable value keeps unchanged parts from re-rendering.
  const context = useMemo<ComposerContextValue>(
    () => ({
      scope,
      draft,
      attachments,
      mentions,
      inputRef,
      agentPickerRef,
      history,
      nativeCommands,
      sideChat,
      reviewOwnerKey,
      onOpenFile,
      placeholder,
      autoFocus,
      hintId: describedBy,
      intake,
      stashOrRestore,
    }),
    [
      scope,
      draft,
      attachments,
      mentions,
      inputRef,
      agentPickerRef,
      history,
      nativeCommands,
      sideChat,
      reviewOwnerKey,
      onOpenFile,
      placeholder,
      autoFocus,
      describedBy,
      intake,
      stashOrRestore,
    ],
  )

  return (
    <ComposerContext value={context}>
      <div data-slot="composer" className={cn('min-w-0', className)} {...props}>
        {children}
        {showHint && (
          <p id={hintId} data-slot="composer-hint" className="text-muted-foreground mt-2 px-0.5 text-[11px]">
            {intake.working ? 'Preparing context…' : hint}
          </p>
        )}
        <Dialog open={stash.open} onOpenChange={stash.setOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Saved prompts</DialogTitle>
            </DialogHeader>
            <ul className="max-h-80 space-y-1 overflow-y-auto">
              {stash.stashes.map(entry => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className="hover:bg-accent flex w-full items-start gap-3 rounded-lg p-3 text-left"
                    onClick={() => stash.restore(entry)}
                  >
                    <Archive className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">
                        {entry.value.trim().split('\n')[0] ||
                          entry.attachments.map(item => item.name).join(', ') ||
                          'Empty prompt'}
                      </span>
                      <span className="text-muted-foreground mt-1 block text-xs">
                        {new Date(entry.createdAt).toLocaleString()} · {entry.attachments.length} attachment
                        {entry.attachments.length === 1 ? '' : 's'}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </DialogContent>
        </Dialog>
      </div>
    </ComposerContext>
  )
}

/** Needs no `ComposerRoot`. */
function ComposerNotices({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="composer-notices" className={cn(className)} {...props} />
}

/** Shown until the selected agent confirms it reads the attached kinds of content. */
function ComposerAttachmentNotice({ className, ...props }: Omit<ComponentProps<'p'>, 'children'>) {
  return (
    <p
      data-slot="composer-attachment-notice"
      className={cn('text-muted-foreground mt-2 text-xs', className)}
      role="status"
      {...props}
    >
      The selected agent has not confirmed support for these attachments. Choose a compatible agent or remove them.
    </p>
  )
}

function ComposerAgentPicker(props: Omit<AgentPickerProps, 'controlRef'>) {
  const { agentPickerRef } = useComposer()
  return <AgentPicker controlRef={agentPickerRef} {...props} />
}

function ComposerPermissionsChip(props: ComponentProps<typeof PermissionsChip>) {
  return (
    <span data-slot="composer-permissions" className="contents">
      <PermissionsChip {...props} />
    </span>
  )
}

/** Inert while context is being prepared, and never takes focus from the editor. */
function ComposerActions({ className, ...props }: ComponentProps<'div'>) {
  const { intake } = useComposer()
  return (
    <div
      data-slot="composer-actions"
      className={cn('ml-auto flex items-center gap-2', className)}
      inert={intake.working || undefined}
      onMouseDown={event => event.preventDefault()}
      {...props}
    />
  )
}

type ComposerSendButtonProps = Omit<ComponentProps<typeof Button>, 'children'> & {
  /** A Run is active: the button queues a follow-up. */
  readonly busy?: boolean
  /** The active Run accepts steering. */
  readonly canSteer?: boolean
}

function ComposerSendButton({ busy = false, canSteer = false, className, ...props }: ComposerSendButtonProps) {
  return (
    <ComposerActionTooltip
      busy={busy}
      canSteer={canSteer}
      trigger={
        <Button
          data-slot="composer-send-button"
          type="button"
          size="icon-sm"
          className={cn('rounded-full', className)}
          aria-label={busy ? 'Queue follow-up' : 'Send'}
          {...props}
        >
          {busy ? <ListPlus className="size-4" /> : <ArrowUp className="size-4" />}
        </Button>
      }
    />
  )
}

type ComposerStopButtonProps = Omit<ComponentProps<typeof Button>, 'children' | 'variant'> & {
  /** Nothing is typed while a Run is active, so Stop is the main action. */
  readonly primary?: boolean
}

function ComposerStopButton({ primary = false, className, ...props }: ComposerStopButtonProps) {
  return (
    <TextTooltip
      label="Stop Run"
      trigger={
        <Button
          data-slot="composer-stop-button"
          type="button"
          size="icon-sm"
          variant={primary ? 'default' : 'outline'}
          className={cn('rounded-full', className)}
          aria-label="Stop Run"
          {...props}
        >
          <Square className="size-3 fill-current" />
        </Button>
      }
    />
  )
}

function ComposerContextStrip({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="composer-context-strip"
      className={cn('text-muted-foreground flex w-full items-center gap-2 px-2 pt-2', className)}
      {...props}
    />
  )
}

function ComposerCheckoutStrip(props: ComponentProps<typeof CheckoutStrip>) {
  return (
    <div data-slot="composer-checkout-strip" className="contents">
      <CheckoutStrip {...props} />
    </div>
  )
}

function ComposerDelegationStrip(props: ComponentProps<typeof DelegationStrip>) {
  return (
    <div data-slot="composer-delegation-strip" className="contents">
      <DelegationStrip {...props} />
    </div>
  )
}

export {
  ComposerActions,
  ComposerAgentPicker,
  ComposerAttachmentNotice,
  ComposerCheckoutStrip,
  ComposerContextStrip,
  ComposerDelegationStrip,
  ComposerInput,
  ComposerNotices,
  ComposerPermissionsChip,
  ComposerRoot,
  ComposerSendButton,
  ComposerStopButton,
}
