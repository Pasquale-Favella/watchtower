import type { Hotkey } from '@tanstack/react-hotkeys'
import type { DesignScreen } from '@watchtower/shared/schemas/design'
import type { DesignToken } from '@watchtower/shared/schemas/design-library'
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceBetween,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceBetween,
  ArrowDown,
  ArrowRight,
  Baseline,
  Blend,
  ChevronDown,
  Component,
  FoldVertical,
  Grid2x2,
  Italic,
  Move,
  MoveHorizontal,
  MoveVertical,
  Rows3,
  Scan,
  Square,
  Underline,
} from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'

import { NameForm } from '../library/NamePopover'
import { roomForTokens } from '../library/token-changes'
import type { CanvasPlace } from './canvas-commands'
import { ComponentSection } from './ComponentSection'
import { BODY } from './document'
import {
  AddButton,
  ColorField,
  IconButton,
  NumberField,
  Section,
  Swatches,
  TextField,
  TokenMenu,
  TokenSwatches,
} from './fields'
import {
  type Color,
  colorText,
  type Flow,
  type Inspected,
  type Shadow,
  shadowText,
  type SizeMode,
  type TokenUse,
} from './inspect'
import { Opening } from './Opening'
import { type Alignment, FLOW_STYLES, sizeModeStyles, type StylesOf } from './style-commands'
import { tokenNamed, tokensOf } from './tokens'
import { useMakeComponent } from './use-components'
import { type InspectorActions, useInspector, useScreenColors } from './use-panels'

const BLACK: Color = { hex: '#000000', alpha: 1 }
const GREY: Color = { hex: '#d4d4d8', alpha: 1 }
const NEW_SHADOW: Shadow = { x: 0, y: 4, blur: 16, spread: 0, color: { hex: '#000000', alpha: 0.16 } }

/** The value all the layers share, or null. */
function shared<Value>(items: readonly Inspected[], read: (item: Inspected) => Value): Value | null {
  const [first, ...others] = items
  if (!first) return null
  const value = read(first)
  const text = JSON.stringify(value)
  return others.every(other => JSON.stringify(read(other)) === text) ? value : null
}

/** The token all the layers take a style from, by the name it has now. */
const tokenIn = (items: readonly Inspected[], { tokens }: InspectorActions, use: TokenUse): string | null => {
  const name = shared(items, item => item.tokens[use] ?? null)
  return name === null ? null : (tokenNamed(tokens, name)?.name ?? null)
}

interface PartProps {
  readonly items: readonly Inspected[]
  readonly actions: InspectorActions
}

/** The styles of the selected layers, or of the page when none is selected. */
export function Inspector({ place, screen }: { readonly place: CanvasPlace; readonly screen: DesignScreen }) {
  const actions = useInspector(place, screen)
  const making = useMakeComponent(place)
  const { items } = actions
  const [first] = items ?? []
  if (!items) return <Opening place={place} screen={screen} />
  if (!first) return null
  const isPage = first.key === BODY
  const kinds = new Set(items.map(({ kind }) => kind))
  const boxes = kinds.size === 1 && kinds.has('box')
  const part = { items, actions }
  const palette: PaletteFor = (onPick, token) => (
    <Palette place={place} screen={screen} actions={actions} token={token} onPick={onPick} />
  )
  return (
    <div className="flex flex-col">
      <div className="flex min-h-9 items-center gap-1 border-b px-3">
        <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {isPage ? 'Screen' : items.length === 1 ? first.name : `${items.length} layers`}
        </h3>
        {making.possible && (
          <IconButton label="Make component" onClick={making.start}>
            <Component />
          </IconButton>
        )}
      </div>
      {!isPage && <ComponentSection key={first.key} place={place} />}
      {!isPage && first.top >= screen.height && (
        <div className="text-muted-foreground flex items-center justify-between gap-2 border-b px-3 py-2 text-xs">
          This is below the end of the screen.
          <Button type="button" variant="outline" size="xs" onClick={actions.makeTaller}>
            Make it taller
          </Button>
        </div>
      )}
      {isPage && <ScreenPlace screen={screen} actions={actions} />}
      {isPage && actions.tokens.themes.length > 1 && <Theme page={first} actions={actions} />}
      {!isPage && <Arrange {...part} />}
      {!isPage && <Position {...part} />}
      {boxes && <Layout {...part} />}
      {first.image && items.length === 1 && <Picture item={first} actions={actions} />}
      <Fill {...part} palette={palette} />
      {!isPage && <Stroke {...part} palette={palette} />}
      {!isPage && <ShadowPart {...part} palette={palette} />}
      {items.every(({ text }) => text !== null) && <Words {...part} palette={palette} />}
    </div>
  )
}

const SCREEN_FIELDS = [
  { side: 'x', label: 'X', name: 'X', change: 'Moved a screen' },
  { side: 'y', label: 'Y', name: 'Y', change: 'Moved a screen' },
  { side: 'width', label: 'W', name: 'Width', change: 'Resized a screen' },
  { side: 'height', label: 'H', name: 'Height', change: 'Resized a screen' },
] as const

function ScreenPlace({ screen, actions }: { readonly screen: DesignScreen; readonly actions: InspectorActions }) {
  return (
    <Section
      title="Position and size"
      action={
        <IconButton label="Fit the height to the content" onClick={actions.fitHeight}>
          <FoldVertical />
        </IconButton>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        {SCREEN_FIELDS.map(({ side, change, ...field }) => (
          <NumberField
            key={side}
            {...field}
            value={screen[side]}
            {...(side === 'width' || side === 'height' ? { min: 1 } : {})}
            onPreview={() => undefined}
            onChange={value => actions.placeScreen(change, { [side]: Math.round(value) })}
          />
        ))}
      </div>
    </Section>
  )
}

function Theme({ page, actions }: { readonly page: Inspected; readonly actions: InspectorActions }) {
  const { themes } = actions.tokens
  return (
    <Section title="Theme">
      <PlainSelect
        name="Theme"
        value={page.theme ?? themes[0] ?? null}
        options={themes.map(theme => ({ value: theme, label: theme }))}
        onChange={actions.setTheme}
      />
    </Section>
  )
}

/** How a palette hands over a token, and what a new one would hold. */
interface TokenPick {
  readonly used: string | null
  /** Null when there is no single color to keep. */
  readonly value: string | null
  readonly onPick: (token: DesignToken) => void
  readonly onKeep: (name: string, value: string) => void
}
type PaletteFor = (onPick: (hex: string) => void, token: TokenPick) => React.ReactNode

function Palette({
  place,
  screen,
  actions,
  token,
  onPick,
}: {
  readonly place: CanvasPlace
  readonly screen: DesignScreen
  readonly actions: InspectorActions
  readonly token: TokenPick
  readonly onPick: (hex: string) => void
}) {
  const colors = useScreenColors(place.designId, screen.id)
  const { tokens } = actions
  const { value } = token
  return (
    <>
      <TokenSwatches tokens={tokensOf(tokens, 'color')} theme={tokens.themes[0] ?? ''} {...token} />
      <Swatches colors={colors} onPick={onPick} />
      {value !== null && token.used === null && roomForTokens(tokens) && (
        <NameForm
          title="Name of the new color token"
          placeholder="Keep as a token, such as action"
          action="Keep"
          autoFocus={false}
          taken={tokens.tokens.map(({ name }) => name)}
          onName={name => token.onKeep(name, value)}
        />
      )}
    </>
  )
}

/** A number that is one CSS property. */
function StyleNumber({
  items,
  actions,
  read,
  change,
  styles,
  scale = 1,
  token,
  children,
  ...field
}: PartProps & {
  readonly read: (item: Inspected) => number | null
  /** Names the step in the history. */
  readonly change: string
  readonly styles: (value: number) => StylesOf
  /** What the field shows for a value of 1. */
  readonly scale?: number
  readonly token?: { readonly use: TokenUse; readonly styles: (value: string) => StylesOf }
} & Omit<React.ComponentProps<typeof NumberField>, 'value' | 'onPreview' | 'onChange'>) {
  const value = shared(items, read)
  return (
    <NumberField
      {...field}
      value={value === null ? null : Math.round(value * scale * 100) / 100}
      onPreview={next => actions.preview(next === null ? null : styles(next / scale))}
      onChange={next => actions.set(change, styles(next / scale))}
    >
      {children}
      {token && (
        <TokenMenu
          name={field.name}
          tokens={tokensOf(actions.tokens, 'size')}
          theme={actions.tokens.themes[0] ?? ''}
          value={tokenIn(items, actions, token.use)}
          onPick={picked => actions.setToken(change, picked, token.styles)}
        />
      )}
    </NumberField>
  )
}

const ALIGNMENTS: readonly {
  readonly to: Alignment
  readonly label: string
  readonly shortcut: Hotkey
  readonly icon: React.ReactNode
}[] = [
  { to: 'left', label: 'Align left', shortcut: 'Alt+A', icon: <AlignStartVertical /> },
  { to: 'center', label: 'Align centers', shortcut: 'Alt+H', icon: <AlignCenterVertical /> },
  { to: 'right', label: 'Align right', shortcut: 'Alt+D', icon: <AlignEndVertical /> },
  { to: 'top', label: 'Align top', shortcut: 'Alt+W', icon: <AlignStartHorizontal /> },
  { to: 'middle', label: 'Align middles', shortcut: 'Alt+V', icon: <AlignCenterHorizontal /> },
  { to: 'bottom', label: 'Align bottom', shortcut: 'Alt+S', icon: <AlignEndHorizontal /> },
]

function Arrange({ items, actions }: PartProps) {
  if (!items.some(({ free }) => free)) return null
  return (
    <div className="flex items-center justify-between border-b px-2 py-1.5">
      {ALIGNMENTS.map(({ to, icon, ...button }) => (
        <IconButton key={to} {...button} onClick={() => actions.align(to)}>
          {icon}
        </IconButton>
      ))}
      <IconButton label="Equal gaps across" disabled={items.length < 3} onClick={() => actions.distribute('x')}>
        <AlignHorizontalSpaceBetween />
      </IconButton>
      <IconButton label="Equal gaps down" disabled={items.length < 3} onClick={() => actions.distribute('y')}>
        <AlignVerticalSpaceBetween />
      </IconButton>
    </div>
  )
}

const SIZE_MODE: Readonly<Record<SizeMode, string>> = {
  auto: 'Automatic',
  fixed: 'Fixed',
  fill: 'Fill',
  fit: 'Fit content',
}
const isSizeMode = (value: unknown): value is SizeMode => typeof value === 'string' && value in SIZE_MODE

function Position({ items, actions }: PartProps) {
  const free = items.every(item => item.free)
  const part = { items, actions }
  return (
    <Section
      title="Position and size"
      action={
        <IconButton label={free ? 'Put back in the layout' : 'Move freely'} pressed={free} onClick={actions.toggleFree}>
          <Move />
        </IconButton>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <StyleNumber
          {...part}
          label="X"
          name="X"
          disabled={!free}
          read={({ box }) => box.x}
          change="Moved a layer"
          styles={value => ({ left: `${value}px`, right: 'auto' })}
        />
        <StyleNumber
          {...part}
          label="Y"
          name="Y"
          disabled={!free}
          read={({ box }) => box.y}
          change="Moved a layer"
          styles={value => ({ top: `${value}px`, bottom: 'auto' })}
        />
        <SizeNumber {...part} side="width" />
        <SizeNumber {...part} side="height" />
        <StyleNumber
          {...part}
          label={<Scan />}
          name="Corner radius"
          min={0}
          read={({ radius }) => radius}
          change="Changed the corners"
          styles={value => ({ 'border-radius': `${value}px` })}
          token={{ use: 'radius', styles: value => ({ 'border-radius': value }) }}
        />
        <StyleNumber
          {...part}
          label="°"
          name="Rotation"
          read={({ rotation }) => rotation}
          change="Rotated a layer"
          styles={value => ({ rotate: value === 0 ? null : `${value}deg` })}
        />
        <StyleNumber
          {...part}
          label={<Blend />}
          name="Opacity"
          unit="%"
          min={0}
          max={100}
          scale={100}
          read={({ opacity }) => opacity}
          change="Changed the opacity"
          styles={value => ({ opacity: value === 1 ? null : `${value}` })}
        />
      </div>
    </Section>
  )
}

function SizeNumber({ items, actions, side }: PartProps & { readonly side: 'width' | 'height' }) {
  const mode = shared(items, item => (side === 'width' ? item.widthMode : item.heightMode))
  const name = side === 'width' ? 'Width' : 'Height'
  return (
    <StyleNumber
      items={items}
      actions={actions}
      label={side === 'width' ? 'W' : 'H'}
      name={name}
      min={0}
      read={({ box }) => box[side]}
      change="Resized a layer"
      styles={value => ({ [side]: `${value}px` })}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`${name} mode`}
          title={mode ? SIZE_MODE[mode] : 'Mixed'}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex h-full shrink-0 items-center gap-0.5 rounded-sm px-1 outline-none focus-visible:ring-2 [&_svg]:size-3"
        >
          {mode === 'fill' && 'Fill'}
          {mode === 'fit' && 'Fit'}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-36">
          <DropdownMenuRadioGroup
            value={mode ?? ''}
            onValueChange={next => {
              if (isSizeMode(next)) actions.set('Resized a layer', element => sizeModeStyles(element, side, next))
            }}
          >
            {(['auto', 'fixed', 'fill', 'fit'] as const).map(item => (
              <DropdownMenuRadioItem key={item} value={item}>
                {SIZE_MODE[item]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </StyleNumber>
  )
}

/** One of a few values, shown as icons. */
function Choice<Value extends string>({
  name,
  value,
  options,
  onChange,
}: {
  readonly name: string
  readonly value: string | null
  readonly options: readonly { readonly value: Value; readonly label: string; readonly icon: React.ReactNode }[]
  readonly onChange: (value: Value) => void
}) {
  return (
    <div role="group" aria-label={name} className="flex w-fit items-center gap-0.5 rounded-md border p-0.5">
      {options.map(option => (
        <IconButton
          key={option.value}
          label={option.label}
          pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
        </IconButton>
      ))}
    </div>
  )
}

const FLOWS: readonly { readonly value: Flow; readonly label: string; readonly icon: React.ReactNode }[] = [
  { value: 'block', label: 'One below the other', icon: <Square /> },
  { value: 'row', label: 'Row', icon: <ArrowRight /> },
  { value: 'column', label: 'Column', icon: <ArrowDown /> },
  { value: 'grid', label: 'Grid', icon: <Grid2x2 /> },
]
const PLACES = [
  { value: 'start', label: 'Start' },
  { value: 'center', label: 'Center' },
  { value: 'end', label: 'End' },
  { value: 'stretch', label: 'Stretch' },
] as const
const SPREADS = [
  { value: 'start', label: 'Start' },
  { value: 'center', label: 'Center' },
  { value: 'end', label: 'End' },
  { value: 'space-between', label: 'Space between' },
] as const
const FLEX_WORDS: Readonly<Record<string, string>> = {
  'flex-start': 'start',
  'flex-end': 'end',
  normal: 'stretch',
}

function Layout(part: PartProps) {
  const { items, actions } = part
  const flow = shared(items, item => item.flow)
  const align = shared(items, item => FLEX_WORDS[item.align] ?? item.align)
  const justify = shared(items, item =>
    item.justify === 'normal' ? 'start' : (FLEX_WORDS[item.justify] ?? item.justify),
  )
  return (
    <Section title="Layout">
      <Choice
        name="Direction"
        value={flow}
        options={FLOWS}
        onChange={next => actions.set('Changed the layout', FLOW_STYLES[next])}
      />
      {flow !== 'block' && (
        <div className="grid grid-cols-2 gap-2">
          <PlainSelect
            name="Align"
            value={align}
            options={PLACES}
            onChange={value => actions.set('Changed the layout', { 'align-items': value })}
          />
          <PlainSelect
            name="Spread"
            value={justify}
            options={SPREADS}
            onChange={value => actions.set('Changed the layout', { 'justify-content': value })}
          />
          <StyleNumber
            {...part}
            label={<Rows3 />}
            name="Gap"
            min={0}
            read={({ gap }) => gap}
            change="Changed the gap"
            styles={value => ({ gap: `${value}px` })}
            token={{ use: 'gap', styles: value => ({ gap: value }) }}
          />
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <StyleNumber
          {...part}
          label={<MoveHorizontal />}
          name="Padding on the sides"
          min={0}
          read={({ paddingX }) => paddingX}
          change="Changed the padding"
          styles={value => ({ 'padding-left': `${value}px`, 'padding-right': `${value}px` })}
          token={{ use: 'paddingX', styles: value => ({ 'padding-left': value, 'padding-right': value }) }}
        />
        <StyleNumber
          {...part}
          label={<MoveVertical />}
          name="Padding above and below"
          min={0}
          read={({ paddingY }) => paddingY}
          change="Changed the padding"
          styles={value => ({ 'padding-top': `${value}px`, 'padding-bottom': `${value}px` })}
          token={{ use: 'paddingY', styles: value => ({ 'padding-top': value, 'padding-bottom': value }) }}
        />
      </div>
    </Section>
  )
}

function PlainSelect<Value extends string>({
  name,
  value,
  options,
  onChange,
}: {
  readonly name: string
  readonly value: string | null
  readonly options: readonly { readonly value: Value; readonly label: string }[]
  readonly onChange: (value: Value) => void
}) {
  return (
    <Select
      value={value}
      onValueChange={next => {
        const option = options.find(item => item.value === next)
        if (option) onChange(option.value)
      }}
    >
      <SelectTrigger size="sm" aria-label={name} title={name} className="w-full rounded-md px-2 text-xs">
        <SelectValue placeholder="Mixed">
          {options.find(option => option.value === value)?.label ?? value ?? 'Mixed'}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const FITS = [
  { value: 'cover', label: 'Cover' },
  { value: 'contain', label: 'Contain' },
  { value: 'fill', label: 'Stretch' },
] as const

function Picture({ item: { image }, actions }: { readonly item: Inspected; readonly actions: InspectorActions }) {
  if (!image) return null
  return (
    <Section title="Image">
      <Button type="button" variant="outline" size="sm" onClick={() => void actions.replaceImage()}>
        Replace image
      </Button>
      <PlainSelect
        name="Fit"
        value={image.fit}
        options={FITS}
        onChange={fit => actions.set('Changed the image fit', { 'object-fit': fit })}
      />
      <TextField
        name="Description"
        value={image.alt}
        placeholder="Describe the image"
        onChange={alt => actions.setAttribute('Described an image', 'alt', alt)}
      />
    </Section>
  )
}

/** A color that is one CSS property. */
function StyleColor({
  actions,
  name,
  token,
  value,
  change,
  styles,
  palette,
  onRemove,
}: {
  readonly actions: InspectorActions
  readonly name: string
  /** Null for a color that cannot be a token of its own. */
  readonly token: { readonly used: string | null } | null
  /** Null when the layers differ. */
  readonly value: Color | null
  readonly change: string
  readonly styles: (color: string) => StylesOf
  readonly palette: PaletteFor
  readonly onRemove?: () => void
}) {
  const set = (color: Color) => actions.set(change, styles(colorText(color)))
  return (
    <ColorField
      name={name}
      value={value ?? BLACK}
      mixed={value === null}
      token={token?.used ?? null}
      palette={palette(hex => set({ hex, alpha: value?.alpha ?? 1 }), {
        used: token?.used ?? null,
        value: token && value && colorText(value),
        onPick: picked => actions.setToken(change, picked, styles),
        onKeep: (name, kept) => void actions.keepColor(change, name, kept, styles),
      })}
      onPreview={color => actions.preview(color && styles(colorText(color)))}
      onChange={set}
      {...(onRemove && { onRemove })}
    />
  )
}

function Fill({ items, actions, palette }: PartProps & { readonly palette: PaletteFor }) {
  const vector = items.every(({ kind }) => kind === 'vector')
  const styles = (color: string): StylesOf => (vector ? { fill: color } : { 'background-color': color })
  const none = items.every(({ fill }) => fill === null)
  const change = 'Changed the fill'
  return (
    <Section
      title="Fill"
      action={none && <AddButton label="Add fill" onClick={() => actions.set(change, styles(colorText(GREY)))} />}
    >
      {!none && (
        <StyleColor
          actions={actions}
          name="Fill"
          token={{ used: tokenIn(items, actions, 'fill') }}
          value={shared(items, ({ fill }) => fill)}
          change={change}
          styles={styles}
          palette={palette}
          onRemove={() => actions.set('Removed the fill', styles(vector ? 'none' : 'transparent'))}
        />
      )}
      {items.some(({ pictured }) => pictured) && (
        <div className="text-muted-foreground flex items-center justify-between text-xs">
          A picture or gradient covers it
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => actions.set('Removed the background picture', { 'background-image': 'none' })}
          >
            Remove
          </Button>
        </div>
      )}
    </Section>
  )
}

function Stroke({ items, actions, palette }: PartProps & { readonly palette: PaletteFor }) {
  const vector = items.every(({ kind }) => kind === 'vector')
  const none = items.every(({ strokeWidth }) => strokeWidth === 0)
  const colorProperty = vector ? 'stroke' : 'border-color'
  const lines = (width: number, color?: string): StylesOf =>
    vector
      ? { 'stroke-width': `${width}`, ...(color && { stroke: color }) }
      : { 'border-style': 'solid', 'border-width': `${width}px`, ...(color && { 'border-color': color }) }
  return (
    <Section
      title="Stroke"
      action={
        none && (
          <AddButton label="Add stroke" onClick={() => actions.set('Added a stroke', lines(1, colorText(BLACK)))} />
        )
      }
    >
      {!none && (
        <>
          <StyleColor
            actions={actions}
            name="Stroke"
            token={{ used: tokenIn(items, actions, 'stroke') }}
            value={shared(items, ({ stroke }) => stroke)}
            change="Changed the stroke"
            styles={color => ({ [colorProperty]: color })}
            palette={palette}
            onRemove={() =>
              actions.set(
                'Removed the stroke',
                vector ? { stroke: 'none' } : { 'border-width': '0', 'border-style': null },
              )
            }
          />
          <StyleNumber
            items={items}
            actions={actions}
            label="Width"
            name="Stroke width"
            min={0}
            read={({ strokeWidth }) => strokeWidth}
            change="Changed the stroke"
            styles={width => lines(width)}
          />
        </>
      )}
    </Section>
  )
}

const SHADOW_FIELDS = [
  { side: 'x', label: 'X', name: 'Shadow X' },
  { side: 'y', label: 'Y', name: 'Shadow Y' },
  { side: 'blur', label: 'Blur', name: 'Shadow blur' },
  { side: 'spread', label: 'Spread', name: 'Shadow spread' },
] as const

function ShadowPart({ items, actions, palette }: PartProps & { readonly palette: PaletteFor }) {
  const shadow = shared(items, item => item.shadow)
  const none = items.every(item => item.shadow === null)
  const styles = (next: Shadow): StylesOf => ({ 'box-shadow': shadowText(next) })
  const remove = () => actions.set('Removed the shadow', { 'box-shadow': 'none' })
  if (items.every(({ kind }) => kind === 'vector')) return null
  return (
    <Section
      title="Shadow"
      action={
        <div className="flex items-center">
          <TokenMenu
            name="Shadow"
            tokens={tokensOf(actions.tokens, 'shadow')}
            theme={actions.tokens.themes[0] ?? ''}
            value={tokenIn(items, actions, 'shadow')}
            onPick={token => actions.setToken('Changed the shadow', token, value => ({ 'box-shadow': value }))}
          />
          {none && <AddButton label="Add shadow" onClick={() => actions.set('Added a shadow', styles(NEW_SHADOW))} />}
        </div>
      }
    >
      {!none && (shadow === 'many' || shadow === null) && (
        <div className="text-muted-foreground flex items-center justify-between text-xs">
          {shadow === null ? 'Mixed shadows' : 'Several shadows'}
          <Button type="button" variant="ghost" size="xs" onClick={remove}>
            Remove
          </Button>
        </div>
      )}
      {shadow !== null && shadow !== 'many' && (
        <>
          <StyleColor
            actions={actions}
            name="Shadow"
            token={null}
            value={shadow.color}
            change="Changed the shadow"
            styles={color => ({
              'box-shadow': `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.spread}px ${color}`,
            })}
            palette={palette}
            onRemove={remove}
          />
          <div className="grid grid-cols-2 gap-2">
            {SHADOW_FIELDS.map(({ side, label, name }) => (
              <StyleNumber
                key={side}
                items={items}
                actions={actions}
                label={label}
                name={name}
                {...(side === 'blur' && { min: 0 })}
                read={() => shadow[side]}
                change="Changed the shadow"
                styles={value => styles({ ...shadow, [side]: value })}
              />
            ))}
          </div>
        </>
      )}
    </Section>
  )
}

const FAMILIES = [
  { value: 'system-ui, sans-serif', label: 'System' },
  { value: 'Inter, system-ui, sans-serif', label: 'Inter' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: 'Verdana, sans-serif', label: 'Verdana' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: '"Times New Roman", Times, serif', label: 'Times New Roman' },
  { value: 'ui-monospace, Menlo, Consolas, monospace', label: 'Monospace' },
] as const
const WEIGHTS = [
  { value: '300', label: 'Light' },
  { value: '400', label: 'Regular' },
  { value: '500', label: 'Medium' },
  { value: '600', label: 'Semibold' },
  { value: '700', label: 'Bold' },
  { value: '800', label: 'Extra bold' },
  { value: '900', label: 'Black' },
] as const
const TEXT_ALIGN = [
  { value: 'left', label: 'Left', icon: <AlignLeft /> },
  { value: 'center', label: 'Center', icon: <AlignCenter /> },
  { value: 'right', label: 'Right', icon: <AlignRight /> },
  { value: 'justify', label: 'Justify', icon: <AlignJustify /> },
] as const

const firstFamily = (family: string): string => family.split(',')[0]?.trim().replaceAll(/["']/g, '') ?? family

function Words({ items, actions, palette }: PartProps & { readonly palette: PaletteFor }) {
  const part = { items, actions }
  const read = <Value,>(pick: (text: NonNullable<Inspected['text']>) => Value) =>
    shared(items, ({ text }) => (text ? pick(text) : null))
  const family = read(text => text.family)
  const known = FAMILIES.find(({ value }) => family !== null && firstFamily(value) === firstFamily(family))
  const families =
    family === null || known ? FAMILIES : [{ value: family, label: firstFamily(family) } as const, ...FAMILIES]
  const italic = read(text => text.italic)
  const underline = read(text => text.underline)
  return (
    <Section
      title="Text"
      action={
        <div className="flex gap-0.5">
          <IconButton
            label="Italic"
            pressed={italic === true}
            onClick={() => actions.set('Changed the text style', { 'font-style': italic ? 'normal' : 'italic' })}
          >
            <Italic />
          </IconButton>
          <IconButton
            label="Underline"
            pressed={underline === true}
            onClick={() =>
              actions.set('Changed the text style', { 'text-decoration-line': underline ? 'none' : 'underline' })
            }
          >
            <Underline />
          </IconButton>
        </div>
      }
    >
      <div className="flex items-center gap-1">
        <PlainSelect
          name="Font"
          value={known?.value ?? family}
          options={families}
          onChange={value => actions.set('Changed the font', { 'font-family': value })}
        />
        <TokenMenu
          name="Font"
          tokens={tokensOf(actions.tokens, 'font')}
          theme={actions.tokens.themes[0] ?? ''}
          value={tokenIn(items, actions, 'family')}
          onPick={token => actions.setToken('Changed the font', token, value => ({ 'font-family': value }))}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <PlainSelect
          name="Weight"
          value={read(text => text.weight)}
          options={WEIGHTS}
          onChange={value => actions.set('Changed the font weight', { 'font-weight': value })}
        />
        <StyleNumber
          {...part}
          label="Size"
          name="Font size"
          min={1}
          read={({ text }) => text?.size ?? null}
          change="Changed the font size"
          styles={value => ({ 'font-size': `${value}px` })}
          token={{ use: 'textSize', styles: value => ({ 'font-size': value }) }}
        />
        <StyleNumber
          {...part}
          label={<Baseline />}
          name="Line height"
          min={0}
          placeholder={items.every(({ text }) => text?.lineHeight === null) ? 'Auto' : 'Mixed'}
          read={({ text }) => text?.lineHeight ?? null}
          change="Changed the line height"
          styles={value => ({ 'line-height': value === 0 ? 'normal' : `${value}px` })}
        />
        <StyleNumber
          {...part}
          label={<MoveHorizontal />}
          name="Letter spacing"
          step={0.1}
          read={({ text }) => text?.spacing ?? null}
          change="Changed the letter spacing"
          styles={value => ({ 'letter-spacing': value === 0 ? 'normal' : `${value}px` })}
        />
      </div>
      <Choice
        name="Text alignment"
        value={read(text => text.align)}
        options={TEXT_ALIGN}
        onChange={value => actions.set('Changed the text alignment', { 'text-align': value })}
      />
      <StyleColor
        actions={actions}
        name="Text color"
        token={{ used: tokenIn(items, actions, 'textColor') }}
        value={read(text => text.color)}
        change="Changed the text color"
        styles={color => ({ color })}
        palette={palette}
      />
    </Section>
  )
}
