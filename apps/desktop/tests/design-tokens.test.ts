import {
  type DesignTokenSet,
  designTokenSetSchema,
  libraryUsesOf,
  tokenCss,
} from '@watchtower/shared/schemas/design-library'
import * as Schema from 'effect/Schema'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'

import { openDocument, serializeDocument } from '../src/renderer/features/design/editor/document.js'
import { applyEdits } from '../src/renderer/features/design/editor/edits.js'
import {
  referencedToken,
  tokenNamed,
  tokenReference,
  tokensEdit,
} from '../src/renderer/features/design/editor/tokens.js'

const window = new Window()
Object.assign(globalThis, { DOMParser: window.DOMParser, CSS: window.CSS })

const action = {
  name: 'action',
  kind: 'color',
  values: { light: '#f4511e', dark: '#ff7a4d' },
  formerNames: ['brand'],
} as const
const ink = { name: 'ink', kind: 'color', values: { light: '#14161a' } } as const
const tokens: DesignTokenSet = { themes: ['light', 'dark'], tokens: [action, ink], fonts: [] }
const library = (tokenRevision: number, set = tokens) => ({
  projectId: 'p-1' as never,
  tokenRevision,
  tokenSameSince: tokenRevision,
  tokens: set,
  components: [],
})

describe('design tokens', () => {
  it('writes every theme in full, and former names too', () => {
    expect(tokenCss(tokens)).toBe(
      `:root, [data-theme="light"] {
  --token-action: #f4511e;
  --token-brand: #f4511e;
  --token-ink: #14161a;
}
[data-theme="dark"] {
  --token-action: #ff7a4d;
  --token-brand: #ff7a4d;
  --token-ink: #14161a;
}`,
    )
  })

  it('refuses a name that another token has or had', () => {
    const accepts = Schema.is(designTokenSetSchema)
    expect(accepts(tokens)).toBe(true)
    expect(accepts({ ...tokens, tokens: [action, { ...ink, name: 'brand' }] })).toBe(false)
  })

  it('finds the token a style refers to, by any name', () => {
    expect(tokenReference(action, tokens)).toBe('var(--token-action, #f4511e)')
    expect(referencedToken('var(--token-brand)')).toBe('brand')
    expect(tokenNamed(tokens, 'brand')).toBe(action)
    expect(referencedToken('var(--action, red)')).toBeNull()
    expect(referencedToken('0 2px var(--token-ink)')).toBeNull()
  })

  it('gives a screen the newest tokens once, and takes them back', () => {
    const document = openDocument('<style>p { color: red }</style><p>Hi</p>')
    const before = serializeDocument(document)
    const first = applyEdits(document, [tokensEdit(library(1))])
    expect(applyEdits(document, [tokensEdit(library(1))])).toEqual([])
    const second = applyEdits(document, [tokensEdit(library(2, { ...tokens, tokens: [ink] }))])
    const html = serializeDocument(document)
    expect(html.match(/data-sheet/g)).toHaveLength(1)
    expect(html).not.toContain('--token-action')
    expect(libraryUsesOf(html)).toEqual([{ componentId: null, revision: 2, count: 1 }])
    applyEdits(document, second)
    expect(libraryUsesOf(serializeDocument(document))).toEqual([{ componentId: null, revision: 1, count: 1 }])
    applyEdits(document, first)
    expect(serializeDocument(document)).toBe(before)
  })
})
