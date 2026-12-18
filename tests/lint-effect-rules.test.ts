import type { Rule } from 'eslint'
import { RuleTester } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, it } from 'vitest'

import { effectLintPlugin } from '../scripts/lint/effect-rules.mjs'

/**
 * Unit tests for the local React and Effect rules in scripts/lint/effect-rules.mjs.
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

const effectImport = "import * as Effect from 'effect/Effect'\n"
const schemaImports = "import * as Effect from 'effect/Effect'\nimport * as Schema from 'effect/Schema'\n"

ruleTester.run('prefer-catch-tags', rule('prefer-catch-tags'), {
  valid: [
    // Recovering from every failure is what Effect.catch is for.
    effectImport +
      'export const a = (e: Effect.Effect<number, Error>) => e.pipe(Effect.catch(() => Effect.succeed(0)))',
    // The fallback replaces the failure instead of passing other tags through.
    effectImport +
      "export const b = (e: Effect.Effect<number, { _tag: 'A' } | { _tag: 'B' }>) => e.pipe(Effect.catch(error => (error._tag === 'A' ? Effect.succeed(1) : Effect.succeed(2))))",
    // The fallback replaces the failure, so this is not a catchReason either.
    effectImport +
      "export const c = (e: Effect.Effect<number, { _tag: 'P'; reason: { _tag: 'NotFound' } }>) => e.pipe(Effect.catch(error => (error.reason._tag === 'NotFound' ? Effect.succeed(0) : Effect.succeed(1))))",
    effectImport +
      'export const d = (e: Effect.Effect<number, Error>) => e.pipe(Effect.catchIf(error => error.message === "x", () => Effect.succeed(0)))',
  ],
  invalid: [
    {
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catch(error => (error._tag === 'A' ? Effect.succeed(1) : Effect.fail(error))))",
      output: effectImport + "export const a = (e: Eff) => e.pipe(Effect.catchTag('A', error => Effect.succeed(1)))",
      errors: [{ messageId: 'catchTag' }],
    },
    {
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catch(error => error._tag === 'A' || error._tag === 'B' ? Effect.succeed(error._tag) : Effect.fail(error)))",
      output:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catchTag(['A', 'B'], error => Effect.succeed(error._tag)))",
      errors: [{ messageId: 'catchTag' }],
    },
    {
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catch(error => { if (error._tag === 'A') return Effect.succeed(1)\n if (error._tag === 'B') return Effect.succeed(2)\n return Effect.fail(error) }))",
      output:
        effectImport +
        'export const a = (e: Eff) => e.pipe(Effect.catchTags({ A: error => Effect.succeed(1), B: error => Effect.succeed(2) }))',
      errors: [{ messageId: 'catchTag' }],
    },
    {
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catch(error => { switch (error._tag) { case 'A': return Effect.succeed(1)\n case 'B': return Effect.succeed(2)\n default: return Effect.fail(error) } }))",
      output:
        effectImport +
        'export const a = (e: Eff) => e.pipe(Effect.catchTags({ A: error => Effect.succeed(1), B: error => Effect.succeed(2) }))',
      errors: [{ messageId: 'catchTag' }],
    },
    {
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catchIf(error => error._tag === 'A', () => Effect.succeed(0)))",
      output: effectImport + "export const a = (e: Eff) => e.pipe(Effect.catchTag('A', () => Effect.succeed(0)))",
      errors: [{ messageId: 'catchTag' }],
    },
    {
      code:
        effectImport +
        "import * as Predicate from 'effect/Predicate'\nexport const a = (e: Eff) => e.pipe(Effect.catchIf(Predicate.isTagged('A'), () => Effect.succeed(0)))",
      output:
        effectImport +
        "import * as Predicate from 'effect/Predicate'\nexport const a = (e: Eff) => e.pipe(Effect.catchTag('A', () => Effect.succeed(0)))",
      errors: [{ messageId: 'catchTag' }],
    },
    {
      // A nested reason: the error tag is unknown without types, so there is no fix.
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catchIf(error => error.reason._tag === 'NotFound', () => Effect.succeed(0)))",
      output: null,
      errors: [{ messageId: 'catchReason' }],
    },
    {
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catch(error => (error.reason._tag === 'NotFound' ? Effect.succeed(0) : Effect.fail(error))))",
      output: null,
      errors: [{ messageId: 'catchReason' }],
    },
    {
      // The predicate names the error tag, and the handler ignores its argument: Effect.catchReason.
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catchIf(error => error._tag === 'PlatformError' && error.reason._tag === 'NotFound', () => Effect.succeed(0)))",
      output:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed(0)))",
      errors: [{ messageId: 'catchReason' }],
    },
    {
      // catchReason hands the handler the reason, not the error, so a handler reading its argument is left alone.
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catchIf(error => error._tag === 'PlatformError' && error.reason._tag === 'NotFound', error => Effect.succeed(error)))",
      output: null,
      errors: [{ messageId: 'catchReason' }],
    },
    {
      // A comment between branches would be lost, so the rewrite is left to a person.
      code:
        effectImport +
        "export const a = (e: Eff) => e.pipe(Effect.catch(error => (error._tag === 'A' ? Effect.succeed(1) : /* rest */ Effect.fail(error))))",
      output: null,
      errors: [{ messageId: 'catchTag' }],
    },
  ],
})

ruleTester.run('prefer-effect-fn', rule('prefer-effect-fn'), {
  valid: [
    effectImport + "export const a = Effect.fn('Probe.a')(function* (n: number) { return n })",
    // Not exported: a module-private helper may stay a plain function.
    effectImport + 'const a = (n: number) => Effect.gen(function* () { return n })',
    // More than the Effect.gen in the body.
    effectImport + 'export function a(n: number) { const m = n + 1\n return Effect.gen(function* () { return m }) }',
  ],
  invalid: [
    {
      filename: 'packages/core/src/probe-module.ts',
      code: effectImport + 'export const a = (n: number) =>\n  Effect.gen(function* () {\n    return n\n  })',
      output: effectImport + "export const a = Effect.fn('ProbeModule.a')(function* (n: number) {\n    return n\n  })",
      errors: [{ messageId: 'effectFn', data: { name: 'a', span: 'ProbeModule.a' } }],
    },
    {
      filename: 'packages/core/src/probe-module.ts',
      code:
        effectImport +
        'export function a<A>(value: A): Effect.Effect<A> {\n  return Effect.gen(function* () {\n    return value\n  })\n}',
      output:
        effectImport +
        "export const a: <A>(value: A) => Effect.Effect<A> = Effect.fn('ProbeModule.a')(function* <A>(value: A) {\n    return value\n  })",
      errors: [{ messageId: 'effectFn' }],
    },
    {
      filename: 'packages/core/src/probe-module.ts',
      code: effectImport + 'export const a = (n: number) => Effect.gen(function* () { return n }).pipe(Effect.orDie)',
      output:
        effectImport + "export const a = Effect.fn('ProbeModule.a')(function* (n: number) { return n }, Effect.orDie)",
      errors: [{ messageId: 'effectFn' }],
    },
    {
      // The pipe reads a parameter, which an Effect.fn pipeable only sees as an extra argument.
      filename: 'packages/core/src/probe-module.ts',
      code: effectImport + 'export const a = (n: number) => Effect.gen(function* () { return n }).pipe(Effect.as(n))',
      output: null,
      errors: [{ messageId: 'effectFn' }],
    },
    {
      // A non-literal default would move from call time to run time.
      filename: 'packages/core/src/probe-module.ts',
      code: effectImport + 'export const a = (n = Date.now()) => Effect.gen(function* () { return n })',
      output: null,
      errors: [{ messageId: 'effectFn' }],
    },
    {
      // A function declaration read above itself would hit the const's temporal dead zone.
      filename: 'packages/core/src/probe-module.ts',
      code:
        effectImport + 'export const early = a\nexport function a() { return Effect.gen(function* () { return 1 }) }',
      output: null,
      errors: [{ messageId: 'effectFn' }],
    },
  ],
})

ruleTester.run('no-inline-schema-compile', rule('no-inline-schema-compile'), {
  valid: [
    schemaImports +
      'const Item = Schema.String\nconst decodeItem = Schema.decodeUnknownSync(Item)\nexport const a = (u: unknown) => decodeItem(u)',
    // The schema is a parameter: nothing to hoist.
    schemaImports + 'export const a = (item: Schema.Codec<string>, u: unknown) => Schema.decodeUnknownSync(item)(u)',
    // Schema combinators named decodeTo/encodeKeys build schemas, they do not compile codecs.
    schemaImports + 'export const a = () => Schema.String.pipe(Schema.decodeTo(Schema.String))',
  ],
  invalid: [
    {
      code:
        schemaImports +
        'const Item = Schema.String\nexport const a = (u: unknown) => Schema.decodeUnknownSync(Item)(u)',
      output:
        schemaImports +
        'const Item = Schema.String\nconst decodeItem = Schema.decodeUnknownSync(Item)\nexport const a = (u: unknown) => decodeItem(u)',
      errors: [{ messageId: 'hoist', data: { method: 'decodeUnknownSync' } }],
    },
    {
      // An imported schema is hoisted below the imports. Both uses want the same insertion, so one fix pass applies
      // the first; the next pass reuses the hoisted const (case below).
      code:
        schemaImports +
        "import { ItemSchema } from './item.js'\nexport const a = (u: unknown) => Schema.is(ItemSchema)(u)\nexport const b = (u: unknown) => Schema.is(ItemSchema)(u)",
      output:
        schemaImports +
        "import { ItemSchema } from './item.js'\n\nconst isItem = Schema.is(ItemSchema)\nexport const a = (u: unknown) => isItem(u)\nexport const b = (u: unknown) => Schema.is(ItemSchema)(u)",
      errors: [{ messageId: 'hoist' }, { messageId: 'hoist' }],
    },
    {
      code:
        schemaImports +
        "import { ItemSchema } from './item.js'\nconst isItem = Schema.is(ItemSchema)\nexport const b = (u: unknown) => Schema.is(ItemSchema)(u)",
      output:
        schemaImports +
        "import { ItemSchema } from './item.js'\nconst isItem = Schema.is(ItemSchema)\nexport const b = (u: unknown) => isItem(u)",
      errors: [{ messageId: 'hoist' }],
    },
    {
      // The short name is taken, so the result kind is appended; a JSON wrapper names its schema plus Json.
      code:
        schemaImports +
        'const itemSchema = Schema.String\nfunction decodeItem() {}\nexport const a = (u: unknown) => Schema.decodeUnknownOption(itemSchema)(u)',
      output:
        schemaImports +
        'const itemSchema = Schema.String\nconst decodeItemOption = Schema.decodeUnknownOption(itemSchema)\nfunction decodeItem() {}\nexport const a = (u: unknown) => decodeItemOption(u)',
      errors: [{ messageId: 'hoist' }],
    },
    {
      code:
        schemaImports +
        'const ITEM_SCHEMA = Schema.String\nexport const a = (u: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(ITEM_SCHEMA))(u)',
      output:
        schemaImports +
        'const ITEM_SCHEMA = Schema.String\nconst decodeItemJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ITEM_SCHEMA))\nexport const a = (u: string) => decodeItemJson(u)',
      errors: [{ messageId: 'hoist' }],
    },
    {
      // A schema that compiles itself in its own declaration cannot be hoisted above itself.
      code: schemaImports + 'export const Tree = Schema.suspend(() => Schema.is(Tree) ? Schema.String : Schema.String)',
      output: null,
      errors: [{ messageId: 'hoist' }],
    },
  ],
})

ruleTester.run('no-check-scan-abort', rule('no-check-scan-abort'), {
  valid: ['export const scan = (signal: AbortSignal) => signal.aborted'],
  invalid: [
    {
      code: "import { checkScanAbort } from './scan.js'\nexport const scan = () => checkScanAbort()",
      errors: [{ messageId: 'retired' }, { messageId: 'retired' }],
    },
  ],
})

ruleTester.run('no-write-file-sync', rule('no-write-file-sync'), {
  valid: ["import { writeFile } from 'node:fs/promises'\nexport const save = () => writeFile('a', 'b')"],
  invalid: [
    {
      code: "import { writeFileSync } from 'node:fs'\nexport const save = () => writeFileSync('a', 'b')",
      errors: [{ messageId: 'sync' }, { messageId: 'sync' }],
    },
    {
      code: "import * as fs from 'node:fs'\nexport const save = () => fs['writeFileSync']('a', 'b')",
      errors: [{ messageId: 'sync' }],
    },
  ],
})

ruleTester.run('no-fiber-collection', rule('no-fiber-collection'), {
  valid: [
    "import * as FiberSet from 'effect/FiberSet'\nexport const fibers = FiberSet.make<unknown, unknown>()",
    'export const names = new Set<string>()',
  ],
  invalid: [
    {
      code: "import * as Fiber from 'effect/Fiber'\nexport const fibers = new Set<Fiber.Fiber<unknown, unknown>>()",
      errors: [{ messageId: 'fiberSet', data: { collection: 'Set' } }],
    },
    {
      code: "import * as Fiber from 'effect/Fiber'\nexport interface Owner { readonly running: Map<string, Fiber.Fiber<void>> }",
      errors: [{ messageId: 'fiberSet', data: { collection: 'Map' } }],
    },
  ],
})
