import { useHotkeys } from '@tanstack/react-hotkeys'
import { ArrowLeft } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId, useMemo, useRef, useState } from 'react'

import { displayShortcut, displayShortcutText } from '@/renderer/platform/shortcuts'
import { Button } from '@/renderer/components/ui/button'
import { Kbd } from '@/renderer/components/ui/kbd'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import {
  PALETTE_BACK_HOTKEY,
  PALETTE_CLOSE_HOTKEY,
  PALETTE_COMPLETE_HOTKEY,
  PALETTE_FORCE_SUBMIT_HOTKEY,
  PALETTE_NEXT_HOTKEY,
  PALETTE_PREVIOUS_HOTKEY,
  PALETTE_SUBMIT_HOTKEY,
  paletteBackspaceGoesBack,
  paletteEnterIntent,
  paletteMoveTarget,
} from './project-browse-state.js'
import {
  type PaletteRow,
  type PaletteSubmit,
  ProjectPaletteContext,
  useProjectPalette,
} from './project-palette-context.js'

export type { PaletteRow, PaletteSubmit } from './project-palette-context.js'

/**
 * The add-project palette: one input, a keyboard-driven option list and a shortcut footer. The root owns the options,
 * the highlight and the submit action; compose it as
 *
 * ```tsx
 * <ProjectPalette label="Project folder" rows={rows} resetKey={directory} submit={submit} onBack={onBack}>
 *   <ProjectPaletteHeader icon={<FolderPlus />}>
 *     <ProjectPaletteInput placeholder="…" value={query} onValueChange={setQuery} />
 *   </ProjectPaletteHeader>
 *   <ProjectPaletteList groupLabel="Directories" emptyMessage={…} />
 *   <ProjectPaletteFooter>{trailing}</ProjectPaletteFooter>
 * </ProjectPalette>
 * ```
 */
function ProjectPalette({
  label,
  rows,
  resetKey,
  autoHighlight = false,
  submit,
  onTab,
  onBack,
  children,
}: {
  readonly label: string
  readonly rows: readonly PaletteRow[]
  /** Highlight state resets whenever this changes, e.g. after browsing into another folder. */
  readonly resetKey: string
  /** Enter activates the first enabled row while nothing is highlighted. */
  readonly autoHighlight?: boolean
  readonly submit?: PaletteSubmit
  /** Returns whether Tab completed something; when it did not, Tab keeps moving focus as usual. */
  readonly onTab?: (active: PaletteRow | null) => boolean
  readonly onBack?: () => void
  readonly children: ReactNode
}) {
  const listId = useId()
  const [highlighted, setHighlighted] = useState<{ readonly key: string; readonly id: string | null }>({
    key: resetKey,
    id: null,
  })
  const highlightedId = highlighted.key === resetKey ? highlighted.id : null
  const value = useMemo(() => {
    const enabledRows = rows.filter(row => !row.disabled)
    const chosen = enabledRows.find(row => row.id === highlightedId) ?? null
    const active = chosen ?? (autoHighlight ? enabledRows[0] : undefined) ?? null
    const optionId = (row: PaletteRow) => `${listId}-${rows.indexOf(row)}`
    const highlight = (row: PaletteRow | null) => setHighlighted({ key: resetKey, id: row?.id ?? null })
    return {
      label,
      listId,
      rows,
      active,
      chosen,
      submit,
      onTab,
      onBack,
      optionId,
      highlight,
      move: (offset: 1 | -1) => {
        const id = paletteMoveTarget(
          enabledRows.map(row => row.id),
          active?.id ?? null,
          offset,
        )
        const next = enabledRows.find(row => row.id === id) ?? null
        highlight(next)
        if (next) document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' })
      },
      enter: (forceSubmit: boolean) => {
        const intent = paletteEnterIntent({
          forceSubmit,
          hasActiveRow: active !== null,
          hasSubmit: submit !== undefined,
          submitDisabled: submit?.disabled ?? true,
        })
        if (intent === 'activate') active?.onActivate()
        else if (intent === 'submit') submit?.onSubmit()
      },
    }
  }, [label, listId, rows, highlightedId, autoHighlight, resetKey, submit, onTab, onBack])
  return (
    <ProjectPaletteContext value={value}>
      <div data-slot="project-palette" className="flex flex-col p-1">
        {children}
      </div>
    </ProjectPaletteContext>
  )
}

/** The input row: a Back button (or the view's icon), the input, then the submit button with its shortcut. */
function ProjectPaletteHeader({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  const { chosen, submit, onBack } = useProjectPalette()
  const submitShortcut = displayShortcutText(chosen ? PALETTE_FORCE_SUBMIT_HOTKEY : PALETTE_SUBMIT_HOTKEY)
  return (
    <div data-slot="project-palette-header" className="flex h-9 items-center gap-2 border-b px-3">
      {onBack ? (
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="text-muted-foreground hover:text-foreground focus-visible:outline-ring flex shrink-0 cursor-pointer items-center rounded-sm focus-visible:outline-2 [&_svg]:size-4"
        >
          <ArrowLeft />
        </button>
      ) : (
        <span aria-hidden="true" className="flex shrink-0 opacity-50 [&_svg]:size-4">
          {icon}
        </span>
      )}
      {children}
      {submit && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          tabIndex={-1}
          className="shrink-0"
          aria-label={`${submit.label} (${submitShortcut})`}
          disabled={submit.disabled}
          onMouseDown={event => event.preventDefault()}
          onClick={submit.onSubmit}
        >
          {submit.label}
          <Kbd>{submitShortcut}</Kbd>
        </Button>
      )}
    </div>
  )
}

/** The combobox input; it owns the palette's keyboard shortcuts. */
function ProjectPaletteInput({
  placeholder,
  value,
  onValueChange,
  disabled,
}: {
  readonly placeholder: string
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly disabled?: boolean | undefined
}) {
  const { label, listId, rows, active, chosen, onTab, onBack, optionId, highlight, move, enter } = useProjectPalette()
  const inputRef = useRef<HTMLInputElement>(null)

  // Scoped to the input. Each callback claims its key itself (the registrations leave preventDefault off)
  // so an Enter that confirms an IME composition, or a Backspace that deletes text, still reaches the input.
  const claim = (event: KeyboardEvent, run: () => void) => {
    if (event.isComposing) return
    event.preventDefault()
    run()
  }
  useHotkeys(
    [
      {
        hotkey: PALETTE_NEXT_HOTKEY,
        callback: event => claim(event, () => move(1)),
        options: { meta: { name: 'Next option', description: 'Highlight the next option' } },
      },
      {
        hotkey: PALETTE_PREVIOUS_HOTKEY,
        callback: event => claim(event, () => move(-1)),
        options: { meta: { name: 'Previous option', description: 'Highlight the previous option' } },
      },
      {
        hotkey: PALETTE_SUBMIT_HOTKEY,
        callback: event => claim(event, () => enter(false)),
        options: {
          meta: { name: 'Submit', description: 'Submit the typed value, or activate the highlighted option' },
        },
      },
      {
        hotkey: PALETTE_FORCE_SUBMIT_HOTKEY,
        callback: event => claim(event, () => enter(true)),
        options: {
          meta: { name: 'Submit typed value', description: 'Submit the typed value even with an option highlighted' },
        },
      },
      {
        hotkey: PALETTE_COMPLETE_HOTKEY,
        callback: event => {
          if (event.isComposing) return
          if (onTab?.(chosen)) event.preventDefault()
        },
        options: {
          enabled: onTab !== undefined,
          meta: { name: 'Complete', description: 'Complete the path or open the highlighted folder' },
        },
      },
      {
        hotkey: PALETTE_BACK_HOTKEY,
        callback: event => {
          if (event.isComposing || !paletteBackspaceGoesBack({ value, repeat: event.repeat })) return
          event.preventDefault()
          onBack?.()
        },
        options: { enabled: onBack !== undefined, meta: { name: 'Back', description: 'Go back from an empty input' } },
      },
    ],
    { target: inputRef, ignoreInputs: false, preventDefault: false, stopPropagation: false },
  )

  return (
    <input
      ref={inputRef}
      data-slot="project-palette-input"
      role="combobox"
      aria-label={label}
      aria-expanded={rows.length > 0}
      aria-controls={listId}
      aria-activedescendant={active ? optionId(active) : undefined}
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      value={value}
      disabled={disabled}
      onChange={event => {
        highlight(null)
        onValueChange(event.target.value)
      }}
      className="placeholder:text-muted-foreground flex h-9 min-w-0 flex-1 bg-transparent py-3 text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
    />
  )
}

/** The scrolling area under the input: an error, a hint, then the options or an empty message. */
function ProjectPaletteList({
  groupLabel,
  hint,
  emptyMessage,
  error,
}: {
  readonly groupLabel?: string
  readonly hint?: string | null
  readonly emptyMessage?: string | null
  readonly error?: string | null
}) {
  const { label, listId, rows } = useProjectPalette()
  return (
    <div
      data-slot="project-palette-list"
      className="no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none"
    >
      {error && (
        <p role="alert" className="text-destructive px-3 py-2 text-sm">
          {error}
        </p>
      )}
      {hint && <p className="text-muted-foreground px-3 py-1.5 text-xs">{hint}</p>}
      {emptyMessage ? (
        <p role="status" className="text-muted-foreground py-6 text-center text-sm">
          {emptyMessage}
        </p>
      ) : (
        rows.length > 0 && (
          <div className="text-foreground overflow-hidden p-1">
            {groupLabel && <div className="text-muted-foreground px-2 py-1.5 text-xs font-medium">{groupLabel}</div>}
            <div role="listbox" id={listId} aria-label={groupLabel ?? label}>
              {rows.map(row => (
                <ProjectPaletteOption key={row.id} row={row} />
              ))}
            </div>
          </div>
        )
      )}
    </div>
  )
}

function ProjectPaletteOption({ row }: { readonly row: PaletteRow }) {
  const { active, optionId, highlight } = useProjectPalette()
  return (
    <TextTooltip
      label={row.description}
      trigger={
        <div
          id={optionId(row)}
          data-slot="project-palette-option"
          role="option"
          aria-selected={row === active}
          aria-disabled={row.disabled || undefined}
          onMouseMove={() => !row.disabled && highlight(row)}
          onMouseDown={event => event.preventDefault()}
          onClick={() => !row.disabled && row.onActivate()}
          className={cn(
            'relative flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-sm select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
            row === active && 'bg-muted text-foreground [&_svg]:text-foreground',
            row.disabled && 'opacity-50',
          )}
        >
          <span aria-hidden="true" className="flex">
            {row.icon}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{row.title}</span>
            {row.description && <span className="text-muted-foreground truncate text-xs">{row.description}</span>}
          </span>
          {row.trailing}
        </div>
      }
    />
  )
}

/** The shortcut legend; `children` sit at its trailing edge (e.g. a `FooterAction`). */
function ProjectPaletteFooter({ children }: { readonly children?: ReactNode }) {
  const { active, chosen, submit, onTab, onBack } = useProjectPalette()
  const enterLabel = active ? 'Select' : (submit?.label ?? 'Select')
  return (
    <div
      data-slot="project-palette-footer"
      className="bg-muted/50 text-muted-foreground -mx-1 mt-1 -mb-1 flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-3">
        <KeyHint keys={[displayShortcut(PALETTE_PREVIOUS_HOTKEY), displayShortcut(PALETTE_NEXT_HOTKEY)]}>
          Navigate
        </KeyHint>
        <KeyHint keys={[displayShortcutText(PALETTE_SUBMIT_HOTKEY)]}>{enterLabel}</KeyHint>
        {chosen && submit && (
          <KeyHint keys={[displayShortcutText(PALETTE_FORCE_SUBMIT_HOTKEY)]}>{submit.label}</KeyHint>
        )}
        {onTab && <KeyHint keys={[displayShortcutText(PALETTE_COMPLETE_HOTKEY)]}>Complete</KeyHint>}
        {onBack && <KeyHint keys={[displayShortcutText(PALETTE_BACK_HOTKEY)]}>Back</KeyHint>}
        <KeyHint keys={[displayShortcutText(PALETTE_CLOSE_HOTKEY)]}>Close</KeyHint>
      </div>
      {children}
    </div>
  )
}

function KeyHint({ keys, children }: { readonly keys: readonly string[]; readonly children: ReactNode }) {
  return (
    <span data-slot="project-palette-key-hint" className="flex items-center gap-1">
      {keys.map(key => (
        <Kbd key={key}>{key}</Kbd>
      ))}
      {children}
    </span>
  )
}

/** A text action for the footer's trailing edge. */
function FooterAction(props: Omit<ComponentProps<typeof Button>, 'type' | 'variant' | 'size'>) {
  return <Button data-slot="project-palette-footer-action" type="button" variant="ghost" size="xs" {...props} />
}

export {
  FooterAction,
  ProjectPalette,
  ProjectPaletteFooter,
  ProjectPaletteHeader,
  ProjectPaletteInput,
  ProjectPaletteList,
}
