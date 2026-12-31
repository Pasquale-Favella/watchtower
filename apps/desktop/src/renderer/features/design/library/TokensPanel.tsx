import type { DesignLibraryView } from '@watchtower/shared/rpc/design'
import type { DesignToken, DesignTokenKind, DesignTokenSet } from '@watchtower/shared/schemas/design-library'
import { ChevronDown, Ellipsis, Plus, X } from 'lucide-react'
import { useState } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'

import { DeleteDialog } from '../DeleteDialog'
import { ColorField, IconButton, NumberField, Section, TextField } from '../editor/fields'
import { familyOptions } from '../editor/fonts'
import { colorText, parseColor } from '../editor/inspect'
import { tokensOf } from '../editor/tokens'
import { FontsSection } from './FontsSection'
import { NameForm, NamePopover } from './NamePopover'
import {
  addTheme,
  addToken,
  removeTheme,
  removeToken,
  renameToken,
  roomForThemes,
  roomForTokens,
  setTokenValue,
} from './token-changes'
import { useTokenChange } from './use-library'

const KINDS: readonly {
  readonly kind: DesignTokenKind
  readonly title: string
  readonly add: string
  readonly placeholder: string
  readonly value: string
}[] = [
  { kind: 'color', title: 'Color', add: 'Add a color', placeholder: 'action', value: '#3b82f6' },
  { kind: 'size', title: 'Size', add: 'Add a size', placeholder: 'radius-card', value: '16px' },
  { kind: 'font', title: 'Font', add: 'Add a font', placeholder: 'text', value: 'system-ui, sans-serif' },
  {
    kind: 'shadow',
    title: 'Shadow',
    add: 'Add a shadow',
    placeholder: 'raised',
    value: '0px 4px 16px 0px #00000029',
  },
]

export function TokensPanel({ library }: { readonly library: DesignLibraryView }) {
  const { projectId, tokens: set } = library
  const change = useTokenChange(projectId)
  const [picked, setPicked] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [first = ''] = set.themes
  const theme = picked !== null && set.themes.includes(picked) ? picked : first
  const names = set.tokens.map(({ name }) => name)
  return (
    <aside aria-label="Tokens" className="w-80 shrink-0 overflow-y-auto border-l">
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
              change("Couldn't add the theme", addTheme(name))
              setPicked(name)
            }}
          />
        )}
      </div>
      {KINDS.map(({ kind, title, add, placeholder, value }) => (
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
                onName={name => change("Couldn't add the token", addToken(name, kind, value))}
              />
            )
          }
        >
          {tokensOf(set, kind).map(token => (
            <TokenRow
              key={token.name}
              token={token}
              set={set}
              theme={theme}
              first={first}
              names={names}
              onValue={next => change("Couldn't change the token", setTokenValue(token.name, theme, next))}
              onRename={to => change("Couldn't rename the token", renameToken(token.name, to))}
              onRemove={() => change("Couldn't delete the token", removeToken(token.name))}
            />
          ))}
        </Section>
      ))}
      <FontsSection library={library} />
      {removing !== null && (
        <DeleteDialog
          title={`Delete the ${removing} theme?`}
          description="Its values are deleted too. Screens that show it go back to the first theme when you update them."
          onDelete={() => change("Couldn't delete the theme", removeTheme(removing))}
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
  const value = own ?? token.values[first] ?? ''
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
        <Dialog open onOpenChange={setRenaming}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>Rename {token.name}</DialogTitle>
            </DialogHeader>
            <NameForm
              title="Name"
              placeholder={token.name}
              action="Rename"
              initial={token.name}
              taken={names.filter(name => name !== token.name)}
              onName={name => {
                setRenaming(false)
                if (name !== token.name) onRename(name)
              }}
            />
          </DialogContent>
        </Dialog>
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
  if (kind === 'color')
    return (
      <ColorField
        name={name}
        value={parseColor(value)}
        palette={null}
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
        onPreview={() => undefined}
        onChange={next => onValue(`${next}px`)}
      />
    )
  const field = <TextField name={name} value={value} onChange={next => next.trim() !== '' && onValue(next.trim())} />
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
