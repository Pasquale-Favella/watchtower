import { inlineStyle } from './document.js'

/** Rules from the page's own window, where `instanceof` does not hold. */
const holdsRules = (rule: CSSRule): rule is CSSGroupingRule => 'cssRules' in rule
const isStyleRule = (rule: CSSRule): rule is CSSStyleRule => 'selectorText' in rule && 'style' in rule
const isMediaRule = (rule: CSSRule): rule is CSSMediaRule => 'media' in rule && holdsRules(rule)

/** The page's own style elements. A linked sheet never loads, and reading it throws. */
export const readableSheets = (document: Document): readonly CSSStyleSheet[] =>
  [...document.styleSheets].filter(({ href }) => href === null)

/** The style rules that apply at the size the page has now, in order. */
export function styleRules(document: Document): readonly CSSStyleRule[] {
  const rules: CSSStyleRule[] = []
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      if (isMediaRule(rule) && !document.defaultView?.matchMedia(rule.media.mediaText).matches) continue
      if (isStyleRule(rule)) rules.push(rule)
      else if (holdsRules(rule)) visit(rule.cssRules)
    }
  }
  for (const sheet of readableSheets(document)) visit(sheet.cssRules)
  return rules
}

export const matches = (element: Element, selector: string): boolean => {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

/**
 * Reads what the page's author wrote for a property, before the browser works it out. Between rules the last one
 * counts, whatever its weight, so the answer needs a check against the computed style.
 */
export function authoredStyles(element: Element): (property: string) => string {
  const inline = inlineStyle(element)
  let own: readonly CSSStyleRule[] | null = null
  return property => {
    const value = inline.getPropertyValue(property)
    if (value !== '') return value
    own ??= styleRules(element.ownerDocument).filter(rule => matches(element, rule.selectorText))
    return own.findLast(rule => rule.style.getPropertyValue(property) !== '')?.style.getPropertyValue(property) ?? ''
  }
}
