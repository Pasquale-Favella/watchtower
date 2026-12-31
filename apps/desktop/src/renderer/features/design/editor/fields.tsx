import type { Hotkey } from '@tanstack/react-hotkeys'
import type { DesignToken, DesignTokenKind } from '@watchtower/shared/schemas/design-library'
import { Diamond, Plus, X } from 'lucide-react'
import { useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { ColorPicker } from '@/renderer/components/ui/color-picker'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Input } from '@/renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { isHexColor } from '@/renderer/platform/lib/color'
import { cn } from '@/renderer/platform/lib/utils'
import { displayShortcut } from '@/renderer/platform/shortcuts'

import type { Color } from './inspect'
import { readNumber } from './read-number'

const FIELD =
  'border-input dark:bg-input/30 focus-within:border-ring focus-within:ring-ring/50 flex h-7 min-w-0 items-center rounded-md border text-xs transition-colors focus-within:ring-2'

export function Section({
  title,
  action,
  children,
}: {
  readonly title: string
  readonly action?: React.ReactNode
  readonly children?: React.ReactNode
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b px-3 py-3 last:border-b-0">
      <div className="flex h-5 items-center justify-between">
        <h3 className="text-xs font-medium">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export function IconButton({
  label,
  shortcut,
  pressed,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string
  readonly shortcut?: Hotkey
  readonly pressed?: boolean
  readonly disabled?: boolean
  readonly onClick: () => void
  readonly children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="aria-pressed:bg-primary/15 aria-pressed:text-primary"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        }
      />
      <TooltipContent>
        {label} {shortcut && <span className="opacity-60">{displayShortcut(shortcut)}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

/** A number the user types, steps with the arrow keys or drags by its label. */
export function NumberField({
  label,
  name,
  value,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit = '',
  placeholder = 'Mixed',
  disabled = false,
  className,
  children,
  onText,
  onPreview,
  onChange,
}: {
  /** Short, shown in the field. */
  readonly label: React.ReactNode
  readonly name: string
  /** Null shows the placeholder. */
  readonly value: number | null
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly unit?: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly className?: string
  /** After the number, such as a menu. */
  readonly children?: React.ReactNode
  /** Takes what was typed before it is read as a number. True when that is all. */
  readonly onText?: (text: string) => boolean
  /** While the label is dragged; null ends it without a change. */
  readonly onPreview: (value: number | null) => void
  readonly onChange: (value: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const drag = useRef<{ readonly x: number; readonly from: number; readonly to: number } | null>(null)
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next * 100) / 100))
  const shown = value === null ? '' : `${value}${unit}`

  const commit = () => {
    if (draft === null) return
    setDraft(null)
    if (onText?.(draft)) return
    const next = readNumber(draft, value ?? 0)
    if (next !== null && clamp(next) !== value) onChange(clamp(next))
  }
  const endDrag = (keep: boolean) => {
    const moved = drag.current
    drag.current = null
    if (!moved) return
    setDraft(null)
    onPreview(null)
    if (keep && moved.to !== value) onChange(moved.to)
  }

  return (
    <div className={cn(FIELD, disabled && 'opacity-50', className)}>
      <span
        aria-hidden
        className={cn(
          'text-muted-foreground flex h-full shrink-0 touch-none items-center pr-1.5 pl-2 select-none [&_svg]:size-3.5',
          !disabled && 'cursor-ew-resize',
        )}
        onPointerDown={event => {
          if (disabled || event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { x: event.clientX, from: value ?? 0, to: value ?? 0 }
        }}
        onPointerMove={event => {
          if (!drag.current) return
          const { x, from, to } = drag.current
          const next = clamp(from + Math.round(event.clientX - x) * step * (event.shiftKey ? 10 : 1))
          if (next === to) return
          drag.current = { x, from, to: next }
          setDraft(`${next}${unit}`)
          onPreview(next)
        }}
        onPointerUp={() => endDrag(true)}
        onPointerCancel={() => endDrag(false)}
      >
        {label}
      </span>
      <input
        aria-label={name}
        inputMode="decimal"
        data-entered={draft === null}
        disabled={disabled}
        value={draft ?? shown}
        placeholder={value === null ? placeholder : undefined}
        className="placeholder:text-muted-foreground h-full w-full min-w-0 bg-transparent pr-1.5 tabular-nums outline-none"
        onFocus={event => event.currentTarget.select()}
        onChange={event => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            commit()
            event.currentTarget.select()
          } else if (event.key === 'Escape' && draft !== null) {
            event.stopPropagation()
            setDraft(null)
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            const from = value ?? 0
            const by = step * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1)
            const typed = draft === null ? null : readNumber(draft, from)
            const next = clamp((typed === null ? from : typed) + by)
            setDraft(null)
            if (next !== value) onChange(next)
          }
        }}
      />
      {children}
    </div>
  )
}

const percent = (alpha: number): number => Math.round(alpha * 100)

/** A color with its opacity, and the colors the screen already uses. */
export function ColorField({
  name,
  value,
  mixed = false,
  token = null,
  palette,
  onText,
  onPreview,
  onChange,
  onRemove,
}: {
  readonly name: string
  readonly value: Color
  readonly mixed?: boolean
  /** The token the color comes from. Any other choice lets go of it. */
  readonly token?: string | null
  readonly palette: React.ReactNode
  /** Takes what was typed when it is no hexadecimal color. */
  readonly onText?: (text: string) => void
  readonly onPreview: (color: Color | null) => void
  readonly onChange: (color: Color) => void
  readonly onRemove?: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    setDraft(null)
    const hex = readHex(draft)
    if (!hex) onText?.(draft)
    if (hex && (hex !== value.hex || mixed || token !== null)) onChange({ hex, alpha: value.alpha })
  }
  return (
    <div className="flex items-center gap-1">
      <div className={cn(FIELD, 'flex-1')}>
        <Popover>
          <PopoverTrigger
            aria-label={`Pick ${name.toLowerCase()}`}
            className="focus-visible:ring-ring mx-1.5 size-4 shrink-0 rounded-[4px] border bg-[conic-gradient(#ccc_25%,#fff_0_50%,#ccc_0_75%,#fff_0)] bg-[length:8px_8px] outline-none focus-visible:ring-2"
          >
            <span
              className="block size-full rounded-[3px]"
              style={{ background: mixed ? undefined : value.hex, opacity: value.alpha }}
            />
          </PopoverTrigger>
          <PopoverContent side="left" align="start" sideOffset={12} className="w-auto">
            <ColorPicker
              label={name}
              value={value.hex}
              onChange={hex => onPreview({ hex, alpha: value.alpha })}
              onChangeEnd={hex => {
                onPreview(null)
                if (hex !== value.hex || token !== null) onChange({ hex, alpha: value.alpha })
              }}
            />
            {palette}
          </PopoverContent>
        </Popover>
        <input
          aria-label={name}
          value={draft ?? (mixed ? '' : (token ?? value.hex.slice(1).toUpperCase()))}
          title={token === null ? undefined : `${token}, ${value.hex.toUpperCase()}`}
          placeholder="Mixed"
          data-entered={draft === null}
          spellCheck={false}
          className="placeholder:text-muted-foreground h-full w-full min-w-0 bg-transparent outline-none"
          onFocus={event => event.currentTarget.select()}
          onChange={event => setDraft(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === 'Enter') commit()
            else if (event.key === 'Escape' && draft !== null) {
              event.stopPropagation()
              setDraft(null)
            }
          }}
        />
        <NumberField
          name={`${name} opacity`}
          label={null}
          value={percent(value.alpha)}
          min={0}
          max={100}
          unit="%"
          className="h-full w-14 shrink-0 rounded-none border-0 border-l bg-transparent focus-within:ring-0 dark:bg-transparent"
          onPreview={alpha => onPreview(alpha === null ? null : { hex: value.hex, alpha: alpha / 100 })}
          onChange={alpha => onChange({ hex: value.hex, alpha: alpha / 100 })}
        />
      </div>
      {onRemove && (
        <IconButton label={`Remove ${name.toLowerCase()}`} onClick={onRemove}>
          <X />
        </IconButton>
      )}
    </div>
  )
}

/** Accepts `#rgb`, `rrggbb` and the like. */
function readHex(text: string): string | null {
  const digits = text.trim().replace(/^#/, '').toLowerCase()
  const hex = `#${digits.length === 3 ? [...digits].map(digit => digit + digit).join('') : digits.slice(0, 6)}`
  return isHexColor(hex) ? hex : null
}

export function Swatches({
  colors,
  onPick,
}: {
  readonly colors: readonly string[]
  readonly onPick: (hex: string) => void
}) {
  if (colors.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-muted-foreground text-xs">On this screen</span>
      <div className="grid w-56 grid-cols-7 gap-1.5">
        {colors.map(hex => (
          <button
            key={hex}
            type="button"
            aria-label={`Use ${hex}`}
            title={hex.toUpperCase()}
            className="focus-visible:ring-ring size-6 rounded-md border outline-none focus-visible:ring-2"
            style={{ background: hex }}
            onClick={() => onPick(hex)}
          />
        ))}
      </div>
    </div>
  )
}

export function TokenSwatches({
  tokens,
  valueOf,
  used,
  onPick,
}: {
  readonly tokens: readonly DesignToken[]
  readonly valueOf: (token: DesignToken) => string
  readonly used: string | null
  readonly onPick: (token: DesignToken) => void
}) {
  if (tokens.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-muted-foreground text-xs">Tokens</span>
      <ul className="-mx-1 flex max-h-44 w-58 flex-col overflow-y-auto">
        {tokens.map(token => (
          <li key={token.name}>
            <button
              type="button"
              aria-pressed={token.name === used}
              className="hover:bg-muted aria-pressed:bg-muted focus-visible:ring-ring flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset"
              onClick={() => onPick(token)}
            >
              <span className="size-4 shrink-0 rounded-[4px] border" style={{ background: valueOf(token) }} />
              <span className="truncate">{token.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function AddButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
  return (
    <IconButton label={label} onClick={onClick}>
      <Plus />
    </IconButton>
  )
}

/** The project's tokens that fit a field, and the one it uses. */
export function TokenMenu({
  name,
  tokens,
  value,
  valueOf,
  onPick,
}: {
  /** What the token is for. */
  readonly name: string
  readonly tokens: readonly DesignToken[]
  readonly value: string | null
  /** In the theme that the layers show. */
  readonly valueOf: (token: DesignToken) => string
  readonly onPick: (token: DesignToken) => void
}) {
  if (tokens.length === 0) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${name} token`}
        title={value ?? 'Use a token'}
        className={cn(
          'focus-visible:ring-ring flex h-full min-h-5 shrink-0 items-center rounded-sm px-1 outline-none focus-visible:ring-2 [&_svg]:size-3',
          value === null ? 'text-muted-foreground hover:text-foreground' : 'text-primary',
        )}
      >
        <Diamond className={value === null ? undefined : 'fill-current'} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 min-w-44">
        <DropdownMenuRadioGroup
          value={value ?? ''}
          onValueChange={next => {
            const token = tokens.find(item => item.name === next)
            if (token) onPick(token)
          }}
        >
          {tokens.map(token => (
            <DropdownMenuRadioItem key={token.name} value={token.name} closeOnClick>
              <span className="truncate">{token.name}</span>
              <TokenSample kind={token.kind} value={valueOf(token)} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** What a token looks like, for the kinds that say little in words. */
export function TokenSample({ kind, value }: { readonly kind: DesignTokenKind; readonly value: string }) {
  if (kind === 'shadow')
    return (
      <span aria-hidden className="ml-auto grid h-6 w-9 shrink-0 place-items-center rounded-sm bg-[#f4f4f2]">
        <span className="block h-3 w-5 rounded-[3px] bg-white" style={{ boxShadow: value }} />
      </span>
    )
  if (kind === 'font')
    return (
      <span aria-hidden className="ml-auto shrink-0 pl-3 text-sm" style={{ fontFamily: value }}>
        Ag
      </span>
    )
  return <span className="text-muted-foreground ml-auto truncate pl-3 text-xs tabular-nums">{value}</span>
}

/** Commits when the field is left, so each word typed is not a step to undo. */
export function TextField({
  name,
  value,
  placeholder,
  onChange,
}: {
  readonly name: string
  readonly value: string
  readonly placeholder?: string
  readonly onChange: (value: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    setDraft(null)
    if (draft !== value) onChange(draft)
  }
  return (
    <Input
      size="sm"
      aria-label={name}
      data-entered={draft === null}
      value={draft ?? value}
      placeholder={placeholder}
      className="rounded-md px-2 text-xs md:text-xs"
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') commit()
        else if (event.key === 'Escape' && draft !== null) {
          event.stopPropagation()
          setDraft(null)
        }
      }}
    />
  )
}
