import type { Rule } from 'eslint'
import { RuleTester } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, it } from 'vitest'

import { effectLintPlugin } from '../scripts/lint/effect-rules.mjs'

/**
 * Unit tests for the local React effect rules in scripts/lint/effect-rules.mjs.
 * tests/lint-boundaries.test.ts pins where eslint.config.mjs applies them; this
 * file pins what each rule reports.
 */

RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
})

function rule(name: string): Rule.RuleModule {
  const definition = effectLintPlugin.rules?.[name]
  if (!definition) throw new Error(`missing rule ${name}`)
  return definition as Rule.RuleModule
}

ruleTester.run('no-effect-in-component', rule('no-effect-in-component'), {
  valid: [
    "import { useMemo } from 'react'\nexport function Row() { useMemo(() => 1, []); return null }",
    'export function Row() { return null }',
  ],
  invalid: [
    {
      code: "import { useEffect } from 'react'\nexport function Row() { useEffect(() => {}, []); return null }",
      errors: [{ messageId: 'component', data: { hook: 'useEffect' } }],
    },
    {
      code: "import { useLayoutEffect as useLayout } from 'react'\nexport function Row() { useLayout(() => {}); return null }",
      errors: [{ messageId: 'component', data: { hook: 'useLayout' } }],
    },
    {
      code: "import * as R from 'react'\nexport function Row() { R.useEffect(() => {}); return null }",
      errors: [{ messageId: 'component', data: { hook: 'R.useEffect' } }],
    },
    {
      code: 'export function Row() { React.useLayoutEffect(() => {}); return null }',
      errors: [{ messageId: 'component', data: { hook: 'React.useLayoutEffect' } }],
    },
  ],
})

ruleTester.run('no-async-effect', rule('no-async-effect'), {
  valid: [
    "import { useEffect } from 'react'\nexport function useTitle(t: string) { useEffect(() => { document.title = t }, [t]) }",
    // Async work outside an effect callback is not this rule's concern.
    'export async function load() { return fetch("/x").then(r => r.json()) }',
    "import { useCallback } from 'react'\nexport function useLoad() { return useCallback(async () => { await fetch('/x') }, []) }",
  ],
  invalid: [
    {
      code: "import { useEffect } from 'react'\nexport function useData(set: (v: unknown) => void) { useEffect(() => { fetch('/x').then(set) }, [set]) }",
      errors: [{ messageId: 'async', data: { hook: 'useEffect' } }],
    },
    {
      code: "import { useEffect } from 'react'\nexport function useData() { useEffect(() => { const load = async () => { await fetch('/x') }; void load() }, []) }",
      errors: [{ messageId: 'async', data: { hook: 'useEffect' } }],
    },
    {
      code: "import { useEffect } from 'react'\nexport function useData() { useEffect(() => { async function load() { await fetch('/x') } void load() }, []) }",
      errors: [{ messageId: 'async', data: { hook: 'useEffect' } }],
    },
    {
      code: "export function useData() { React.useLayoutEffect(async () => { await fetch('/x') }, []) }",
      errors: [{ messageId: 'async', data: { hook: 'React.useLayoutEffect' } }],
    },
  ],
})
