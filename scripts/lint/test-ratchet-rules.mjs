import { readFileSync } from 'node:fs'
import { relative } from 'node:path'

import { importedEffectBindings, isRunCall } from './effect-rules.mjs'

// A file under its budget also fails until the budget is lowered, so counts only go down. Budgets
// are per file because ESLint caches and lints files in parallel, so a rule only ever sees one.

export const TEST_RATCHET_BASELINE_PATH = new URL('./test-ratchets.json', import.meta.url)

const timerModules = new Set(['timers', 'node:timers', 'timers/promises', 'node:timers/promises'])
const timerExports = new Set(['setTimeout', 'setImmediate', 'scheduler'])
const globalTimers = new Set(['setTimeout', 'setImmediate'])
const timerHosts = new Set(['globalThis', 'global', 'window', 'timers'])
const waitNames = new Set(['setTimeout', 'setImmediate', 'sleep', 'delay', 'yieldNow', 'wait'])

function ratchetPath(context) {
  return relative(context.cwd, context.filename).replaceAll('\\', '/')
}

function ratchet(context, describe, visitors) {
  const baseline = context.options[0]?.baseline ?? {}
  const file = ratchetPath(context)
  const budget = baseline[file] ?? 0
  const found = []
  const collect = node => found.push(node)
  return {
    ...visitors(collect),
    'Program:exit'(program) {
      if (found.length > budget) {
        for (const node of found.slice(budget)) {
          context.report({
            node,
            messageId: 'exceeded',
            data: { what: describe, count: String(found.length), budget: String(budget), file },
          })
        }
      } else if (found.length < budget) {
        context.report({
          node: program,
          loc: { line: 1, column: 0 },
          messageId: 'stale',
          data: { what: describe, count: String(found.length), budget: String(budget), file },
        })
      }
    },
  }
}

const ratchetSchema = [
  {
    type: 'object',
    properties: { baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } } },
    additionalProperties: false,
  },
]

function ratchetMessages(advice) {
  return {
    exceeded: `{{file}} has {{count}} {{what}}; its ratchet allows {{budget}}. ${advice}`,
    stale:
      '{{file}} has {{count}} {{what}}, below its ratchet of {{budget}}. Lower its entry in scripts/lint/test-ratchets.json (node scripts/lint/test-ratchets.mjs --write).',
  }
}

function importedTimers(program) {
  const names = new Map()
  const namespaces = new Set()
  for (const declaration of program.body) {
    if (declaration.type !== 'ImportDeclaration' || !timerModules.has(declaration.source.value)) continue
    for (const specifier of declaration.specifiers) {
      if (specifier.type === 'ImportSpecifier') {
        const imported = specifier.imported.name ?? specifier.imported.value
        if (timerExports.has(imported)) names.set(specifier.local.name, imported)
      } else {
        namespaces.add(specifier.local.name)
      }
    }
  }
  return { names, namespaces }
}

function isTimerCall(node, timers) {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee
  if (callee.type === 'Identifier') return globalTimers.has(callee.name) || timers.names.has(callee.name)
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return false
  const object = callee.object
  // scheduler.wait from node:timers/promises
  if (callee.property.name === 'wait' && object.type === 'Identifier' && timers.names.get(object.name) === 'scheduler')
    return true
  if (!globalTimers.has(callee.property.name) || object.type !== 'Identifier') return false
  return timerHosts.has(object.name) || timers.namespaces.has(object.name)
}

function calledName(node) {
  const callee = node.callee
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier')
    return callee.property.name
  return undefined
}

function isClockRead(node) {
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object.type === 'Identifier' &&
    ['Date', 'performance'].includes(node.callee.object.name) &&
    node.callee.property.type === 'Identifier' &&
    node.callee.property.name === 'now'
  )
}

function contains(context, root, predicate) {
  let hit = false
  const visit = node => {
    if (hit || !node || typeof node.type !== 'string') return
    if (predicate(node)) {
      hit = true
      return
    }
    for (const key of context.sourceCode.visitorKeys[node.type] ?? []) {
      const child = node[key]
      if (Array.isArray(child)) child.forEach(visit)
      else visit(child)
    }
  }
  visit(root)
  return hit
}

const noManualEffectRuntimeInTests = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Ratchet manual Effect.run* calls in tests down towards @effect/vitest' },
    schema: ratchetSchema,
    messages: ratchetMessages(
      'Write the test as it.effect / it.live / layer(...) from @effect/vitest (tests/support/effect.ts) instead of running the Effect by hand.',
    ),
  },
  create(context) {
    const bindings = importedEffectBindings(context.sourceCode.ast)
    return ratchet(context, 'manual Effect.run* calls', collect => ({
      CallExpression(node) {
        if (isRunCall(node, bindings)) collect(node)
      },
    }))
  },
}

const noPollingLoopInTests = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Ratchet loops that poll a condition with timers, sleeps or clock deadlines in tests' },
    schema: ratchetSchema,
    messages: ratchetMessages(
      'Wait for the event itself: complete a Deferred or offer to a Queue from the fake, and advance TestClock for scheduled work.',
    ),
  },
  create(context) {
    const isWait = node => node.type === 'CallExpression' && waitNames.has(calledName(node) ?? '')
    const loop = collect => node => {
      const condition = node.test
      if (condition && contains(context, condition, isClockRead)) return collect(node)
      if (contains(context, node.body, isWait) || (condition && contains(context, condition, isWait))) collect(node)
    }
    return ratchet(context, 'polling loops', collect => ({
      WhileStatement: loop(collect),
      DoWhileStatement: loop(collect),
      ForStatement: loop(collect),
    }))
  },
}

const noRealTimeWaitInTests = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Ratchet real-time timers (setTimeout, setImmediate, timers/promises) in tests' },
    schema: ratchetSchema,
    messages: ratchetMessages(
      'Use TestClock for scheduled work and a Deferred, Queue or Latch for ordering instead of a real-time wait.',
    ),
  },
  create(context) {
    const timers = importedTimers(context.sourceCode.ast)
    return ratchet(context, 'real-time timer calls', collect => ({
      CallExpression(node) {
        if (isTimerCall(node, timers)) collect(node)
      },
    }))
  },
}

export const testRatchetPlugin = {
  meta: { name: 'watchtower-test-ratchets' },
  rules: {
    'no-manual-effect-runtime-in-tests': noManualEffectRuntimeInTests,
    'no-polling-loop-in-tests': noPollingLoopInTests,
    'no-real-time-wait-in-tests': noRealTimeWaitInTests,
  },
}

export function testRatchetRules(baselines = JSON.parse(readFileSync(TEST_RATCHET_BASELINE_PATH, 'utf8'))) {
  return Object.fromEntries(
    Object.keys(testRatchetPlugin.rules).map(rule => [
      `watchtower-tests/${rule}`,
      ['error', { baseline: baselines[rule] ?? {} }],
    ]),
  )
}
