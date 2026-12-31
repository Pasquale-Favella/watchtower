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

const isScopeRule = (rule: CSSRule): rule is CSSScopeRule => 'start' in rule && 'end' in rule

/** The element around `element` that the rule's scope starts from. Undefined for a rule without a scope. */
export function scopeRootOf(rule: CSSRule, element: Element): Element | null | undefined {
  for (let at = rule.parentRule; at; at = at.parentRule)
    if (isScopeRule(at)) {
      const root = at.start ? element.closest(at.start) : null
      const limit = at.end ? element.closest(at.end) : null
      return limit !== null && limit !== root && root?.contains(limit) ? null : root
    }
}

/** As `matches`, for a selector whose `:scope` is `root`. */
export function matchesFrom(root: Element, element: Element, selector: string): boolean {
  if (root === element) return matches(element, selector)
  try {
    return [...root.querySelectorAll(selector)].includes(element)
  } catch {
    return false
  }
}

const reaches = (rule: CSSStyleRule, element: Element): boolean => {
  const root = scopeRootOf(rule, element)
  if (root === undefined) return matches(element, rule.selectorText)
  return root !== null && matchesFrom(root, element, rule.selectorText)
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
    own ??= styleRules(element.ownerDocument).filter(rule => reaches(rule, element))
    return own.findLast(rule => rule.style.getPropertyValue(property) !== '')?.style.getPropertyValue(property) ?? ''
  }
}
