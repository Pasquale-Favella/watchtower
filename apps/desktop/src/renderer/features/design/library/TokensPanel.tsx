import type { DesignLibraryView } from '@watchtower/shared/rpc/design'
import {
  type DesignToken,
  type DesignTokenKind,
  type DesignTokenSet,
  tokenValue,
} from '@watchtower/shared/schemas/design-library'
import { ChevronDown, Ellipsis, Plus, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { cn } from '@/renderer/platform/lib/utils'

import { DeleteDialog } from '../DeleteDialog'
import { ColorField, IconButton, NumberField, Section, TextField, TokenSample } from '../editor/fields'
import { familyOptions } from '../editor/fonts'
import { colorText, parseColor } from '../editor/inspect'
import { tokensOf } from '../editor/tokens'
import { FontsSection } from './FontsSection'
import { NameDialog, NamePopover } from './NamePopover'
import {
  addTheme,
  addToken,
  removeTheme,
  removeToken,
  renameToken,
  roomForThemes,
  roomForTokens,
  setTokenValue,
  tokenValueFrom,
} from './token-changes'
import { useFonts } from './use-fonts'
import { useTokenChange } from './use-library'

const KINDS: readonly {
  readonly kind: DesignTokenKind
  readonly title: string
  readonly add: string
  readonly hint: string
  readonly placeholder: string
  readonly value: string
}[] = [
  {
    kind: 'color',
    title: 'Color',
    add: 'Add a color',
    hint: 'One name for a color, with a value for each theme.',
    placeholder: 'action',
    value: '#3b82f6',
  },
  {
    kind: 'size',
    title: 'Size',
    add: 'Add a size',
    hint: 'For corners, gaps and text.',
    placeholder: 'radius-card',
    value: '16px',
  },
  {
    kind: 'font',
    title: 'Font',
    add: 'Add a font',
    hint: 'For titles, text or code.',
    placeholder: 'text',
    value: 'system-ui, sans-serif',
  },
  {
    kind: 'shadow',
    title: 'Shadow',
    add: 'Add a shadow',
    hint: 'For cards and menus.',
    placeholder: 'raised',
    value: '0px 4px 16px 0px #00000029',
  },
]

export function TokensPanel({ library }: { readonly library: DesignLibraryView }) {
  const { projectId, tokens: set } = library
  const { change, remove } = useTokenChange(projectId)
  const panel = useRef<HTMLElement>(null)
  /** For what went away with the control that had the focus. */
  const focus = () => panel.current?.focus()
  const fonts = useFonts(library)
  const [dropping, setDropping] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [first = ''] = set.themes
  const theme = picked !== null && set.themes.includes(picked) ? picked : first
  const names = set.tokens.map(({ name }) => name)
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Tokens"
      className={cn(
        'w-80 shrink-0 overflow-y-auto border-l outline-none',
        dropping && 'ring-ring bg-muted/50 ring-2 ring-inset',
      )}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDropping(true)
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          setDropping(false)
      }}
      onDrop={event => {
        event.preventDefault()
        setDropping(false)
        void fonts.add([...event.dataTransfer.files])
      }}
    >
      <div className="flex min-h-11 items-center gap-1 border-b px-3 py-2">
        <h2 className="flex-1 text-sm font-medium">Tokens</h2>
        {set.themes.length > 1 && (
          <SegTabs
            aria-label="Theme"
            options={set.themes.map(value => ({ value, label: value }))}
            value={theme}
            onChange={setPicked}
          />
        )}
        {theme !== first && (
          <IconButton label={`Delete the ${theme} theme`} onClick={() => setRemoving(theme)}>
            <X />
          </IconButton>
        )}
        {roomForThemes(set) && (
          <NamePopover
            trigger={
              <Button
                type="button"
                variant="ghost"
                size={set.themes.length > 1 ? 'icon-xs' : 'xs'}
                aria-label="Add a theme"
              >
                <Plus />
                {set.themes.length === 1 && 'Theme'}
              </Button>
            }
            title="Name of the new theme"
            placeholder="dark"
            action="Add"
            taken={set.themes}
            onName={name => {
              void change("Couldn't add the theme", addTheme(name))
              setPicked(name)
            }}
          />
        )}
      </div>
      {KINDS.map(({ kind, title, add, hint, placeholder, value }) => (
        <Section
          key={kind}
          title={title}
          action={
            roomForTokens(set) && (
              <NamePopover
                trigger={
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={add} title={add}>
                    <Plus />
                  </Button>
                }
                title={`Name of the new ${kind}`}
                placeholder={placeholder}
                action="Add"
                taken={names}
                onName={name => void change("Couldn't add the token", addToken(name, kind, value))}
              />
            )
          }
        >
          {tokensOf(set, kind).length === 0 && <p className="text-muted-foreground text-xs">{hint}</p>}
          {tokensOf(set, kind).map(token => (
            <TokenRow
              // Its first name, so that a rename leaves the focus where it is.
              key={token.formerNames?.at(-1) ?? token.name}
              token={token}
              set={set}
              theme={theme}
              first={first}
              names={names}
              onValue={next => void change("Couldn't change the token", setTokenValue(token.name, theme, next))}
              onRename={to => void change("Couldn't rename the token", renameToken(token.name, to))}
              onRemove={() =>
                void remove(token.name, removeToken(token.name), 'Layers that use it keep its value.').then(focus)
              }
            />
          ))}
        </Section>
      ))}
      <FontsSection tokens={set} fonts={fonts} onDeleted={focus} />
      {removing !== null && (
        <DeleteDialog
          title={`Delete the ${removing} theme?`}
          description="Its values are deleted too. Screens that show it go back to the first theme when you update them."
          onDelete={() =>
            void remove(`the ${removing} theme`, removeTheme(removing), 'Its values went with it.').then(focus)
          }
          onClose={() => setRemoving(null)}
        />
      )}
    </aside>
  )
}

function TokenRow({
  token,
  set,
  theme,
  first,
  names,
  onValue,
  onRename,
  onRemove,
}: {
  readonly token: DesignToken
  readonly set: DesignTokenSet
  readonly theme: string
  readonly first: string
  readonly names: readonly string[]
  readonly onValue: (value: string | null) => void
  readonly onRename: (name: string) => void
  readonly onRemove: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const own = token.values[theme]
  const value = tokenValue(token, set.themes, theme)
  return (
    <div className="flex min-h-7 items-center gap-1 text-xs">
      <span className="min-w-0 flex-1 truncate" title={token.name}>
        {token.name}
        {own === undefined && <span className="text-muted-foreground"> as in {first}</span>}
      </span>
      <div className="w-36 shrink-0">
        <TokenValue token={token} set={set} value={value} onValue={onValue} />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="ghost" size="icon-xs" aria-label={`Actions for ${token.name}`} />}
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onClick={() => setRenaming(true)}>Rename</DropdownMenuItem>
          {theme !== first && own !== undefined && (
            <DropdownMenuItem onClick={() => onValue(null)}>Use the value of {first}</DropdownMenuItem>
          )}
          <DropdownMenuItem variant="destructive" onClick={onRemove}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {renaming && (
        <NameDialog
          title={`Rename ${token.name}`}
          name={token.name}
          taken={names}
          onName={onRename}
          onClose={() => setRenaming(false)}
        />
      )}
    </div>
  )
}

const PIXELS = /^-?\d+(?:\.\d+)?px$/

function TokenValue({
  token: { name, kind },
  set,
  value,
  onValue,
}: {
  readonly token: DesignToken
  readonly set: DesignTokenSet
  readonly value: string
  readonly onValue: (value: string) => void
}) {
  /** False when it is no value for this token, after it said so. */
  const setText = (text: string) => {
    const next = tokenValueFrom(kind, text)
    if (next === null)
      toast.info(`“${text.trim()}” is not a ${kind}`, {
        id: 'design:token-value',
        description: `${name} stays ${value}.`,
      })
    else if (next !== value) onValue(next)
    return next !== null
  }
  if (kind === 'color')
    return (
      <ColorField
        name={name}
        value={parseColor(value)}
        palette={null}
        onText={setText}
        onPreview={() => undefined}
        onChange={color => onValue(colorText(color))}
      />
    )
  if (kind === 'size' && PIXELS.test(value))
    return (
      <NumberField
        name={name}
        label={
          <span
            className="bg-foreground/70 block h-0.5 rounded-full"
            style={{ width: Math.min(24, Number.parseFloat(value)) }}
          />
        }
        value={Number.parseFloat(value)}
        unit="px"
        // Sums and pixels are read by the field itself.
        onText={text => /[a-z]\s*$/i.test(text) && !/px\s*$/i.test(text) && (setText(text), true)}
        onPreview={() => undefined}
        onChange={next => onValue(`${next}px`)}
      />
    )
  const field = <TextField name={name} value={value} onChange={setText} />
  if (kind === 'shadow')
    return (
      <div className="flex items-center gap-1">
        {field}
        <TokenSample kind={kind} value={value} />
      </div>
    )
  if (kind !== 'font') return field
  return (
    <div className="flex items-center gap-0.5">
      {field}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="ghost" size="icon-xs" aria-label={`Pick a font for ${name}`} />}
        >
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 min-w-44">
          {familyOptions(set).map(option => (
            <DropdownMenuItem key={option.value} onClick={() => onValue(option.value)}>
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
