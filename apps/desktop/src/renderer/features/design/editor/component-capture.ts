import {
  COMPONENT_ATTRIBUTE,
  type DesignComponentContent,
  type DesignComponentProperty,
} from '@watchtower/shared/schemas/design-library'

import { namesIn, ownElements, parseOne, PART, SLOT, templateOf } from './component.js'
import { HIDDEN, inlineStyle, NAME } from './document.js'
import { authoredStyles, matches, matchesFrom, readableSheets, scopeRootOf } from './style-rules.js'

/** Names the element whose words, or whose presence, a property sets. */
export const TEXT_PROPERTY = 'data-component-text'
export const TOGGLE_PROPERTY = 'data-component-toggle'
const VARIANT = 'data-component-variant-'
const FORMER_VARIANT = 'data-component-was-'
export const variantAttribute = (property: string): string => `${VARIANT}${property}`

/** Without the variants and options that a revision does not have. */
export function dropUnknownVariants(instance: Element, properties: readonly DesignComponentProperty[]): void {
  for (const { name, value } of [...instance.attributes]) {
    if (!name.startsWith(VARIANT)) continue
    const isKnown = properties.some(
      property =>
        property._tag === 'variant' && variantAttribute(property.name) === name && property.options.includes(value),
    )
    if (!isKnown) instance.removeAttribute(name)
  }
}

/** Where an instance stands is its own affair, not the component's. */
const PLACEMENT = new Set([
  ...['position', 'left', 'top', 'right', 'bottom', 'z-index', 'rotate', 'order', 'float'],
  ...['margin-left', 'margin-top', 'margin-right', 'margin-bottom'],
  ...['align-self', 'justify-self', 'flex-grow', 'flex-shrink', 'flex-basis'],
  ...['grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'],
])

/** A style declaration on its own, to work out what another one should hold. */
const styleFrom = (text: string): CSSStyleDeclaration => {
  const { style } = document.createElement('div')
  style.cssText = text
  return style
}

/** Splits the styles of a component's root into those that place it and those that make its look. */
export function splitStyles(text: string): { readonly place: string; readonly look: string } {
  const [place, look] = [styleFrom(text), styleFrom(text)]
  for (const name of namesIn(styleFrom(text))) (PLACEMENT.has(name) ? look : place).removeProperty(name)
  return { place: place.cssText, look: look.cssText }
}

/** Weighs more than any selector a page is likely to hold, as the inline style it stands for did. */
const INLINE_WEIGHT = 9

/** Finds one part of the component, with the weight of so many classes. */
const partSelector = (part: string, weight: number): string =>
  part === ''
    ? weight === 0
      ? ':where(:scope)'
      : ':scope'.repeat(weight)
    : `:where([${PART}="${part}"])${`[${PART}]`.repeat(weight)}`

/** The rule that holds a part's own styles, for all variants or for one. */
export const ownSelector = (part: string, variant = ''): string => {
  const own = partSelector(part, INLINE_WEIGHT)
  if (variant === '') return own
  return part === '' ? `${own}${variant}` : `:scope${variant} ${own}`
}

const DYNAMIC =
  /::[\w-]+(?:\([^)]*\))?|:(?:hover|focus-visible|focus-within|focus|active|visited|any-link|link|target|disabled|enabled|checked|indeterminate|placeholder-shown|before|after)\b/g

/** The selector without the states an element is in only at times, so it can be tried on the page. */
const settled = (selector: string): string => {
  const bare = selector.replaceAll(DYNAMIC, '')
  return bare.trim() === '' || /[\s>+~]$/.test(bare) ? `${bare}*` : bare
}

const hasState = (selector: string): boolean => selector.search(DYNAMIC) >= 0
const splitCompounds = (selector: string): readonly string[] => selector.split(/[\s>+~]+(?![^()]*\))/)

/** The states of the element itself, and of the root when the selector names it. Null when another element has one. */
function statesOf(selector: string, root: Element): { readonly own: string; readonly root: string } | null {
  const compounds = [...splitCompounds(selector)]
  const own = (compounds.pop()?.match(DYNAMIC) ?? []).join('')
  let ofRoot = ''
  for (const compound of compounds) {
    const states = compound.match(DYNAMIC)
    if (!states) continue
    if (!matches(root, settled(compound))) return null
    ofRoot += states.join('')
  }
  return { own, root: ofRoot }
}

/** By its commas, except those inside brackets. */
export function splitSelectors(list: string): readonly string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (const [index, char] of [...list].entries()) {
    if (char === '(' || char === '[') depth += 1
    if (char === ')' || char === ']') depth -= 1
    if (char !== ',' || depth > 0) continue
    parts.push(list.slice(from, index).trim())
    from = index + 1
  }
  return [...parts, list.slice(from).trim()]
}

const weightOf = (selector: string): number => {
  const plain = settled(selector).replaceAll(/:where\([^)]*\)/g, '')
  return (plain.match(/[.[]|(?<!:):(?!not|is|has)[\w-]+/g)?.length ?? 0) + (plain.match(/#/g)?.length ?? 0) * 4
}

interface Copied {
  /** The layer, and what it holds. */
  readonly own: Element
  readonly part: string | null
  /** The same element in a box that knows nothing of the page around it. */
  readonly alone: Element | null
}

/** Rules that reach the copied elements, written so that they need nothing outside the component. */
function rulesFor(root: Element, copied: readonly Copied[]): readonly string[] {
  /** `rule` is where the declarations stand, which for nested ones is inside the rule that `list` comes from. */
  const portable = (rule: CSSRule, list: string, declarations: CSSStyleDeclaration): readonly string[] => {
    if (declarations.length === 0) return []
    const others: string[] = []
    const ofRoot: string[] = []
    for (const selector of splitSelectors(list)) {
      const tried = settled(selector)
      const weight = weightOf(selector)
      const hits = copied.flatMap(copy => {
        const scope = scopeRootOf(rule, copy.own)
        // An instance's own rules are in its component already.
        if (scope === null || (scope === root && root.hasAttribute(COMPONENT_ATTRIBUTE))) return []
        const isHit = scope ? matchesFrom(scope, copy.own, tried) : matches(copy.own, tried)
        return isHit ? [{ ...copy, scope }] : []
      })
      const bound = hits.filter(({ alone, scope }) => (scope ? scope !== root : !alone || !matches(alone, tried)))
      if (bound.length < hits.length) others.push(selector)
      for (const { part, own, scope } of bound) {
        // What the scope's root is in at times, this component can't know.
        if (
          scope &&
          splitCompounds(selector)
            .slice(0, -1)
            .some(item => item.includes(':scope') && hasState(item))
        )
          continue
        const states = statesOf(selector, root)
        if (part === null || !states) continue
        const tag = weight === 0 && part !== '' ? own.localName : ''
        ;(part === '' ? ofRoot : others).push(
          `${states.root && `:scope${states.root} `}${tag}${partSelector(part, weight)}${states.own}`,
        )
      }
    }
    const { look } = splitStyles(declarations.cssText)
    return [
      ...(ofRoot.length > 0 && look !== '' ? [`${[...new Set(ofRoot)].join(', ')} { ${look} }`] : []),
      ...(others.length > 0 ? [`${[...new Set(others)].join(', ')} { ${declarations.cssText} }`] : []),
    ]
  }
  const visit = (rules: CSSRuleList, parent: string | null): readonly string[] =>
    [...rules].flatMap((rule): readonly string[] => {
      if ('selectorText' in rule) {
        const { selectorText, style, cssRules } = rule as CSSStyleRule
        const list = parent === null ? selectorText : selectorText.replaceAll('&', `:is(${parent})`)
        return [...portable(rule, list, style), ...visit(cssRules, list)]
      }
      // Declarations that follow a nested rule, or stand in a condition inside one.
      if (parent !== null && 'style' in rule) return portable(rule, parent, rule.style as CSSStyleDeclaration)
      if (!('cssRules' in rule)) return []
      const inside = visit((rule as CSSGroupingRule).cssRules, parent)
      const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{')).trim()
      if (inside.length === 0 || prelude.startsWith('@keyframes')) return []
      return prelude.startsWith('@scope') ? inside : [`${prelude} {\n${inside.join('\n')}\n}`]
    })
  return readableSheets(root.ownerDocument).flatMap(sheet => visit(sheet.cssRules, null))
}

/** The animations that the rules start. */
function keyframesFor(document: Document, css: string): readonly string[] {
  const found: string[] = []
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      if ('name' in rule && rule.cssText.startsWith('@keyframes')) {
        if (new RegExp(`animation[^;]*\\b${CSS.escape(String(rule.name))}\\b`).test(css)) found.push(rule.cssText)
      } else if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of readableSheets(document)) visit(sheet.cssRules)
  return [...new Set(found)]
}

const INHERITED = [
  ...['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing'],
  ...['text-align', 'text-transform', 'white-space', 'list-style-type', 'cursor'],
]

/** What the layer takes from the page around it, as the page's author wrote it when that is a token. */
function inheritedStyles(root: Element): string {
  const view = root.ownerDocument.defaultView
  const parent = root.parentElement
  if (!view || !parent) return ''
  const computed = view.getComputedStyle(parent)
  const plain = view.getComputedStyle(root.ownerDocument.documentElement)
  const around: Element[] = []
  for (let at: Element | null = parent; at; at = at.parentElement) around.push(at)
  const readers = around.map(authoredStyles)
  return INHERITED.flatMap(name => {
    const value = computed.getPropertyValue(name)
    const written = readers.map(read => read(name)).find(text => text !== '') ?? ''
    // A line height without a unit follows the size of the text.
    const kept = written.includes('var(--token-') || /^[\d.]+$/.test(written) ? written : value
    return kept === '' || (written === '' && value === plain.getPropertyValue(name)) ? [] : [`${name}: ${kept};`]
  }).join(' ')
}

/** The page's variables that the component reads, with the value they have here. */
function variablesFor(root: Element, text: string): string {
  const style = root.ownerDocument.defaultView?.getComputedStyle(root)
  const names = new Set([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name = '']) => name))
  return [...names]
    .filter(name => !name.startsWith('--token-'))
    .flatMap(name => {
      const value = style?.getPropertyValue(name).trim()
      return value ? [`${name}: ${value};`] : []
    })
    .join(' ')
}

interface Taken {
  readonly part: string
  readonly look: string
}

/** Takes the inline styles out of a template, for rules that a variant can overrule. */
export function takeStyles(template: Element): readonly Taken[] {
  const taken: Taken[] = []
  const visit = (element: Element, part: string) => {
    // What was changed in an instance of another component stays with that instance.
    if (part !== '' && element.hasAttribute(COMPONENT_ATTRIBUTE)) return
    // Being hidden is read from the element itself.
    if (!element.hasAttribute(HIDDEN)) {
      const text = inlineStyle(element).cssText
      const look = part === '' ? splitStyles(text).look : text
      if (look !== '') taken.push({ part, look })
      element.removeAttribute('style')
    }
    for (const child of element.children) {
      const own = child.getAttribute(PART)
      if (own !== null) visit(child, own)
    }
  }
  visit(template, '')
  return taken
}

const pairs = (own: Element, copy: Element): readonly (readonly [Element, Element])[] => [
  [own, copy],
  ...[...own.children].flatMap((child, index) => {
    const twin = copy.children[index]
    return twin ? pairs(child, twin) : []
  }),
]

/** Whether the layer decides how the element looks, which is not so for the parts of a component inside it. */
function isShapedBy(root: Element, element: Element): boolean {
  for (let at = element; at !== root;) {
    const around = at.parentElement?.closest(`[${SLOT}], [${COMPONENT_ATTRIBUTE}]`)
    if (!around || around === root || !root.contains(around)) return true
    if (!around.hasAttribute(SLOT)) return false
    // What a slot holds stands where the instance with the slot stands.
    const holder = around.closest(`[${COMPONENT_ATTRIBUTE}]`)
    if (!holder || holder === root || !root.contains(holder)) return true
    at = holder
  }
  return true
}

/** The page's rules for a layer and what it holds, as far as `takes` allows. The template must have the same shape. */
export function captureRules(
  root: Element,
  template: Element,
  takes: (element: Element) => boolean,
): readonly string[] {
  // Rules that reach a layer only through the page around it, or through the root, need another selector.
  const box = document.createElement('x-alone')
  box.append(...[...template.children].map(child => child.cloneNode(true)))
  const alone = new Map(
    [...box.children].flatMap((child, index) => {
      const twin = template.children[index]
      return twin ? pairs(twin, child) : []
    }),
  )
  const copied = pairs(root, template)
    .filter(([own]) => takes(own))
    .filter(([own]) => isShapedBy(root, own))
    .map(([own, copy]): Copied => ({
      own,
      part: own === root ? '' : copy.getAttribute(PART),
      alone: alone.get(copy) ?? null,
    }))
  return copied.length === 0 ? [] : rulesFor(root, copied)
}

/** Makes a component of a layer on the canvas, whose page must have loaded. */
export function captureComponent(root: Element, name: string): DesignComponentContent | null {
  const template = parseOne(document, templateOf(root))
  if (!template) return null
  // A layer that was part of a component may carry the names of properties this one does not have.
  for (const element of ownElements(template))
    for (const attribute of [TEXT_PROPERTY, TOGGLE_PROPERTY, SLOT]) element.removeAttribute(attribute)
  template.setAttribute(NAME, name)
  const rules = captureRules(root, template, () => true)
  const position = root.ownerDocument.defaultView?.getComputedStyle(root).position
  const own = takeStyles(template).map(({ part, look }) => `${ownSelector(part)} { ${look} }`)
  const body = [...rules, ...own].join('\n')
  const base = [
    // What it holds may be placed from its corner.
    ...(position === undefined || position === 'static' ? [] : ['position: relative;']),
    variablesFor(root, `${body} ${template.outerHTML}`),
    inheritedStyles(root),
  ].filter(text => text !== '')
  const css = [
    ...keyframesFor(root.ownerDocument, body),
    ...(base.length === 0 ? [] : [`:where(:scope) { ${base.join(' ')} }`]),
    body,
  ].join('\n')
  const content = { html: template.outerHTML, css, properties: [] }
  // The look of a variant it showed stays, without taking part in a variant that gets the same name.
  return [...template.attributes]
    .filter(({ name: attribute }) => attribute.startsWith(VARIANT))
    .reduce(({ html, css: rules }, { name: attribute }) => {
      const former = `${FORMER_VARIANT}${crypto.randomUUID().slice(0, 8)}`
      return {
        html: html.replace(`${attribute}=`, `${former}=`),
        css: rules.replaceAll(`[${attribute}=`, `[${former}=`),
        properties: [],
      }
    }, content)
}

/** The rules of a component's CSS, read as they stand in its scope. */
function rulesOf(css: string): CSSRuleList | null {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(`@scope (x) {\n${css}\n}`)
  const [scope] = sheet.cssRules
  return scope && 'cssRules' in scope ? (scope as CSSGroupingRule).cssRules : null
}

/** Puts styles in the rule of a selector, after all others when there is none yet. */
export function mergeRule(css: string, selector: string, look: string): string {
  const rules = rulesOf(css)
  const found = [...(rules ?? [])].find(rule => 'selectorText' in rule && rule.selectorText === selector)
  if (!rules || !found) return `${css}\n${selector} { ${look} }`
  const { style } = found as CSSStyleRule
  const next = styleFrom(look)
  for (const name of namesIn(next)) style.setProperty(name, next.getPropertyValue(name), next.getPropertyPriority(name))
  return [...rules].map(rule => rule.cssText).join('\n')
}

/** Without the look of a variant, or of one of its options. */
export function withoutVariant(css: string, name: string, option: string | null): string {
  const rules = rulesOf(css)
  if (!rules) return css
  const mark = option === null ? `[${variantAttribute(name)}=` : `[${variantAttribute(name)}="${option}"]`
  return [...rules]
    .filter(rule => !('selectorText' in rule && String(rule.selectorText).includes(mark)))
    .map(rule => rule.cssText)
    .join('\n')
}

/** The element of the component that one of its properties sets. */
export const partOf = (root: Element, attribute: string, name: string): Element | null =>
  ownElements(root).find(element => element.getAttribute(attribute) === name) ?? null

/** The value each property has in an instance or a template. Drops those whose element is gone. */
export const propertiesIn = (
  root: Element,
  properties: readonly DesignComponentProperty[],
): readonly DesignComponentProperty[] =>
  properties.flatMap((property): readonly DesignComponentProperty[] => {
    if (property._tag === 'variant') {
      const value = root.getAttribute(variantAttribute(property.name))
      return [value !== null && property.options.includes(value) ? { ...property, value } : property]
    }
    const element = partOf(root, property._tag === 'text' ? TEXT_PROPERTY : TOGGLE_PROPERTY, property.name)
    if (!element) return []
    return property._tag === 'text'
      ? [{ ...property, value: element.textContent ?? '' }]
      : [{ ...property, value: !element.hasAttribute(HIDDEN) }]
  })
