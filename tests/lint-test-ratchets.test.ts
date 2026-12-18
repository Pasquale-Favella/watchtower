import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Rule } from 'eslint'
import { RuleTester } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import { TEST_RATCHET_BASELINE_PATH, testRatchetPlugin, testRatchetRules } from '../scripts/lint/test-ratchet-rules.mjs'

/**
 * Unit tests for the test ratchets in scripts/lint/test-ratchet-rules.mjs: each
 * rule counts one pattern per file and fails above or below the file budget.
 */

RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } })
const filename = join(process.cwd(), 'tests', 'ratchet-probe.test.ts')
const budget = (count: number) => [{ baseline: { 'tests/ratchet-probe.test.ts': count } }]

function rule(name: string): Rule.RuleModule {
  const definition = testRatchetPlugin.rules?.[name]
  if (!definition) throw new Error(`missing rule ${name}`)
  return definition as Rule.RuleModule
}

const twoRuns = "import { Effect } from 'effect'\nEffect.runPromise(Effect.void)\nEffect.runSync(Effect.void)"

ruleTester.run('no-manual-effect-runtime-in-tests', rule('no-manual-effect-runtime-in-tests'), {
  valid: [
    { filename, code: "import { it } from '@effect/vitest'\nit.effect('x', () => Effect.void)" },
    { filename, code: twoRuns, options: budget(2) },
    // A method that merely shares the name is not an Effect runtime call.
    { filename, code: 'runtime.runPromise(effect)' },
    { filename, code: "import * as Effect from 'effect/Effect'\nEffect.runFork(Effect.void)", options: budget(1) },
  ],
  invalid: [
    {
      filename,
      code: twoRuns,
      options: budget(1),
      errors: [
        {
          messageId: 'exceeded',
          line: 3,
          data: { file: 'tests/ratchet-probe.test.ts', what: 'manual Effect.run* calls', count: '2', budget: '1' },
        },
      ],
    },
    {
      filename,
      code: "import { runPromiseExit as run } from 'effect/Effect'\nrun(effect)",
      errors: [{ messageId: 'exceeded', line: 2 }],
    },
    { filename, code: twoRuns, options: budget(3), errors: [{ messageId: 'stale', line: 1 }] },
    // A budget is per file: another file's budget does not cover this one.
    {
      filename,
      code: twoRuns,
      options: [{ baseline: { 'tests/other.test.ts': 2 } }],
      errors: [{ messageId: 'exceeded' }, { messageId: 'exceeded' }],
    },
  ],
})

ruleTester.run('no-polling-loop-in-tests', rule('no-polling-loop-in-tests'), {
  valid: [
    { filename, code: 'while (i < 10) i++' },
    { filename, code: 'for (const item of items) await item' },
    { filename, code: 'while (true) { const next = yield* Queue.take(queue) }' },
    {
      filename,
      code: 'while (state.calls.length === 0) await new Promise(resolve => setTimeout(resolve, 0))',
      options: budget(1),
    },
  ],
  invalid: [
    {
      filename,
      code: 'while (state.calls.length === 0) await new Promise(resolve => setTimeout(resolve, 0))',
      errors: [{ messageId: 'exceeded' }],
    },
    {
      filename,
      code: 'while (!done() && Date.now() < deadline) { check() }',
      errors: [{ messageId: 'exceeded' }],
    },
    { filename, code: 'do { yield* Effect.sleep(10) } while (!ready)', errors: [{ messageId: 'exceeded' }] },
    { filename, code: 'for (;;) { if (ready) break; await delay(5) }', errors: [{ messageId: 'exceeded' }] },
    {
      filename,
      code: 'while (native.streams.length === 0) await new Promise(resolve => setImmediate(resolve))',
      options: budget(2),
      errors: [{ messageId: 'stale' }],
    },
  ],
})

ruleTester.run('no-real-time-wait-in-tests', rule('no-real-time-wait-in-tests'), {
  valid: [
    { filename, code: "import * as TestClock from 'effect/testing/TestClock'\nTestClock.adjust('1 hour')" },
    { filename, code: 'vi.advanceTimersByTime(50)' },
    { filename, code: 'await new Promise(resolve => setTimeout(resolve, 50))', options: budget(1) },
  ],
  invalid: [
    { filename, code: 'await new Promise(resolve => setTimeout(resolve, 50))', errors: [{ messageId: 'exceeded' }] },
    { filename, code: 'globalThis.setImmediate(done)', errors: [{ messageId: 'exceeded' }] },
    {
      filename,
      code: "import { setTimeout as delay } from 'node:timers/promises'\nawait delay(10)",
      errors: [{ messageId: 'exceeded' }],
    },
    {
      filename,
      code: "import { scheduler } from 'node:timers/promises'\nawait scheduler.wait(10)",
      errors: [{ messageId: 'exceeded' }],
    },
    {
      filename,
      code: "import * as timers from 'node:timers'\ntimers.setTimeout(done, 1)",
      errors: [{ messageId: 'exceeded' }],
    },
  ],
})

describe('test ratchet baseline', () => {
  const baseline = JSON.parse(readFileSync(TEST_RATCHET_BASELINE_PATH, 'utf8')) as Record<
    string,
    Record<string, number>
  >

  it('holds a positive budget for every rule, only for files that exist', () => {
    expect(Object.keys(baseline).sort()).toEqual(Object.keys(testRatchetPlugin.rules ?? {}).sort())
    for (const budgets of Object.values(baseline)) {
      for (const [file, count] of Object.entries(budgets)) {
        expect(existsSync(join(process.cwd(), file)), file).toBe(true)
        expect(count, file).toBeGreaterThan(0)
      }
    }
  })

  it('feeds every rule its budgets as an error', () => {
    expect(testRatchetRules(baseline)).toEqual({
      'watchtower-tests/no-manual-effect-runtime-in-tests': [
        'error',
        { baseline: baseline['no-manual-effect-runtime-in-tests'] },
      ],
      'watchtower-tests/no-polling-loop-in-tests': ['error', { baseline: baseline['no-polling-loop-in-tests'] }],
      'watchtower-tests/no-real-time-wait-in-tests': ['error', { baseline: baseline['no-real-time-wait-in-tests'] }],
    })
  })
})
