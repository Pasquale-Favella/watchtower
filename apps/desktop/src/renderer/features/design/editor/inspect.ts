import { THEME_ATTRIBUTE, tokenVariable } from '@watchtower/shared/schemas/design-library'

import type { Box } from '../camera.js'
import { isText, keyOf, kindOf, type LayerElement, type LayerKind, layerName } from './document.js'
import { boxOf, isFree, sizeOf } from './picking.js'
import { authoredStyles } from './style-rules.js'
import { referencedToken } from './tokens.js'

export interface Color {
  /** `#rrggbb`. */
  readonly hex: string
  /** From 0 to 1. */
  readonly alpha: number
}

const RGB = /^rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)(?:[,/ ]+([\d.]+))?\)$/

const byte = (value: number): string => Math.round(value).toString(16).padStart(2, '0')

let probe: OffscreenCanvasRenderingContext2D | null = null

/** Reads any color the browser can paint. */
function paintedColor(value: string): Color {
  probe ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  if (!probe) return { hex: '#000000', alpha: 1 }
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = '#000'
  probe.fillStyle = value
  probe.fillRect(0, 0, 1, 1)
  const [red = 0, green = 0, blue = 0, alpha = 255] = probe.getImageData(0, 0, 1, 1).data
  return { hex: `#${byte(red)}${byte(green)}${byte(blue)}`, alpha: Math.round((alpha / 255) * 100) / 100 }
}

export function parseColor(value: string): Color {
  const [, red, green, blue, alpha] = RGB.exec(value) ?? []
  if (red === undefined || green === undefined || blue === undefined) return paintedColor(value)
  return {
    hex: `#${byte(Number(red))}${byte(Number(green))}${byte(Number(blue))}`,
    alpha: alpha === undefined ? 1 : Number(alpha),
  }
}

export const colorText = ({ hex, alpha }: Color): string => (alpha >= 1 ? hex : `${hex}${byte(alpha * 255)}`)

export interface Shadow {
  readonly x: number
  readonly y: number
  readonly blur: number
  readonly spread: number
  readonly color: Color
}

const SHADOW = /^(\S.*?\)|#\w+|\w+) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px$/

/** Null for none; `many` for what the fields cannot show, such as several or inner shadows. */
export function parseShadow(value: string): Shadow | 'many' | null {
  if (value === 'none' || value === '') return null
  const [, color, x, y, blur, spread] = SHADOW.exec(value) ?? []
  if (color === undefined || (color.match(/\(/g) ?? []).length > 1) return 'many'
  return { x: Number(x), y: Number(y), blur: Number(blur), spread: Number(spread), color: parseColor(color) }
}

export const shadowText = ({ x, y, blur, spread, color }: Shadow): string =>
  `${x}px ${y}px ${blur}px ${spread}px ${colorText(color)}`

export type Flow = 'block' | 'row' | 'column' | 'grid'
export type SizeMode = 'fixed' | 'fill' | 'fit' | 'auto'

export type TokenUse =
  'fill' | 'stroke' | 'shadow' | 'radius' | 'gap' | 'paddingX' | 'paddingY' | 'textColor' | 'textSize' | 'family'

/** Where the author may have written each one. */
const TOKEN_PROPERTIES: Readonly<Record<TokenUse, readonly string[]>> = {
  fill: ['background-color', 'background'],
  stroke: ['border-color', 'border-top-color'],
  shadow: ['box-shadow'],
  radius: ['border-radius'],
  gap: ['gap'],
  paddingX: ['padding-left', 'padding-inline', 'padding'],
  paddingY: ['padding-top', 'padding-block', 'padding'],
  textColor: ['color'],
  textSize: ['font-size'],
  family: ['font-family'],
}
const VECTOR_PROPERTIES = { fill: ['fill'], stroke: ['stroke'] } as const

function tokensOf(
  element: Element,
  vector: boolean,
  style: CSSStyleDeclaration,
  shown: Readonly<Partial<Record<TokenUse, Color | number | null>>>,
): Inspected['tokens'] {
  const authored = authoredStyles(element)
  const tokens: Partial<Record<TokenUse, string>> = {}
  const properties = { ...TOKEN_PROPERTIES, ...(vector && VECTOR_PROPERTIES) }
  for (const [use, names] of Object.entries(properties) as [TokenUse, readonly string[]][]) {
    const written = names.map(authored).find(value => value !== '')
    const token = written === undefined ? null : referencedToken(written)
    const value = token === null ? '' : style.getPropertyValue(tokenVariable(token)).trim()
    if (token === null || value === '') continue
    const now = shown[use]
    // Another rule may win over the one that was found.
    if (typeof now === 'number' && value.endsWith('px') && number(value) !== now) continue
    if (typeof now === 'object' && now !== null) {
      const { hex, alpha } = parseColor(value)
      if (hex !== now.hex || Math.abs(alpha - now.alpha) > 0.01) continue
    }
    tokens[use] = token
  }
  return tokens
}

/** What the panel shows of one layer, in the units of its screen. */
export interface Inspected {
  readonly key: string
  readonly name: string
  readonly kind: LayerKind
  readonly free: boolean
  /** `x` and `y` are measured from the container of a free layer, and from the screen otherwise. */
  readonly box: Box
  /** From the top of the screen. */
  readonly top: number
  readonly widthMode: SizeMode
  readonly heightMode: SizeMode
  readonly rotation: number
  readonly opacity: number
  /** Null when the corners differ. */
  readonly radius: number | null
  /** Null for none. */
  readonly fill: Color | null
  /** A gradient or a picture behind the content. */
  readonly pictured: boolean
  readonly strokeWidth: number
  readonly stroke: Color
  readonly shadow: Shadow | 'many' | null
  readonly flow: Flow
  readonly gap: number
  readonly align: string
  readonly justify: string
  /** Null when the two sides differ. */
  readonly paddingX: number | null
  readonly paddingY: number | null
  readonly text: InspectedText | null
  /** The theme it asks for, or null when it takes the one around it. */
  readonly theme: string | null
  /** The one it shows, from itself or from around it. Null for the first theme. */
  readonly shownTheme: string | null
  /** The tokens its styles refer to. */
  readonly tokens: Readonly<Partial<Record<TokenUse, string>>>
  readonly image: { readonly alt: string; readonly fit: string } | null
}

export interface InspectedText {
  readonly family: string
  readonly size: number
  readonly weight: string
  readonly italic: boolean
  readonly underline: boolean
  /** Null for the font's own. */
  readonly lineHeight: number | null
  readonly spacing: number
  readonly align: string
  readonly color: Color
}

const number = (value: string): number => Math.round((Number.parseFloat(value) || 0) * 100) / 100
const same = <Value>(first: Value, ...others: readonly Value[]): Value | null =>
  others.every(other => other === first) ? first : null

function modeOf(element: Element, side: 'width' | 'height'): SizeMode {
  const value = element.computedStyleMap().get(side)?.toString() ?? 'auto'
  if (value === 'auto') return 'auto'
  if (value === '100%' || value === 'stretch' || value === '-webkit-fill-available') return 'fill'
  return value.endsWith('-content') ? 'fit' : 'fixed'
}

const flowOf = ({ display, flexDirection }: CSSStyleDeclaration): Flow => {
  if (display.endsWith('grid')) return 'grid'
  if (!display.endsWith('flex')) return 'block'
  return flexDirection.startsWith('row') ? 'row' : 'column'
}

const ALIGN: Readonly<Record<string, string>> = { start: 'left', end: 'right', justify: 'left' }

export function inspect(element: LayerElement): Inspected | null {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element)
  if (!style) return null
  const kind = kindOf(element)
  const free = isFree(element)
  const { x, y } = boxOf(element)
  const vector = kind === 'vector'
  const fill = parseColor(vector ? (style.fill === 'none' ? 'transparent' : style.fill) : style.backgroundColor)
  const strokeValue = vector ? (style.stroke === 'none' ? 'transparent' : style.stroke) : style.borderTopColor
  const stroked = vector ? style.stroke !== 'none' : style.borderTopStyle !== 'none'
  const item = {
    key: keyOf(element),
    name: layerName(element),
    kind,
    free,
    theme: element.getAttribute(THEME_ATTRIBUTE),
    shownTheme: element.closest(`[${THEME_ATTRIBUTE}]`)?.getAttribute(THEME_ATTRIBUTE) ?? null,
    box: {
      x: free ? number(style.left) : number(`${x}`),
      y: free ? number(style.top) : number(`${y}`),
      ...sizeOf(element),
    },
    top: y,
    widthMode: modeOf(element, 'width'),
    heightMode: modeOf(element, 'height'),
    rotation: style.rotate === 'none' ? 0 : number(style.rotate),
    opacity: number(style.opacity),
    radius: same(
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomLeftRadius,
      style.borderBottomRightRadius,
    )
      ? number(style.borderTopLeftRadius)
      : null,
    fill: fill.alpha === 0 ? null : fill,
    pictured: style.backgroundImage !== 'none',
    strokeWidth: stroked ? number(vector ? style.strokeWidth : style.borderTopWidth) : 0,
    stroke: parseColor(strokeValue),
    shadow: parseShadow(style.boxShadow),
    flow: flowOf(style),
    gap: number(style.rowGap),
    align: style.alignItems,
    justify: style.justifyContent,
    paddingX: same(number(style.paddingLeft), number(style.paddingRight)),
    paddingY: same(number(style.paddingTop), number(style.paddingBottom)),
    text:
      isText(element) || kind === 'box'
        ? {
            family: style.fontFamily,
            size: number(style.fontSize),
            weight: style.fontWeight,
            italic: style.fontStyle !== 'normal',
            underline: style.textDecorationLine.includes('underline'),
            lineHeight: style.lineHeight === 'normal' ? null : number(style.lineHeight),
            spacing: number(style.letterSpacing),
            align: ALIGN[style.textAlign] ?? style.textAlign,
            color: parseColor(style.color),
          }
        : null,
    image: element.localName === 'img' ? { alt: element.getAttribute('alt') ?? '', fit: style.objectFit } : null,
  }
  const { radius, gap, paddingX, paddingY, stroke, text } = item
  const shown = {
    fill,
    stroke,
    radius,
    gap,
    paddingX,
    paddingY,
    textColor: text?.color ?? null,
    textSize: text?.size ?? null,
  }
  return { ...item, tokens: tokensOf(element, vector, style, shown) }
}

const PALETTE_MAX = 14

/** The colors a screen uses, the most common first. */
export function colorsIn(document: Document): readonly string[] {
  const counts = new Map<string, number>()
  for (const element of document.body.querySelectorAll('*')) {
    const style = document.defaultView?.getComputedStyle(element)
    if (!style) continue
    for (const value of [style.backgroundColor, element.textContent?.trim() ? style.color : 'transparent']) {
      const color = parseColor(value)
      if (color.alpha === 1) counts.set(color.hex, (counts.get(color.hex) ?? 0) + 1)
    }
  }
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .slice(0, PALETTE_MAX)
    .map(([hex]) => hex)
}
