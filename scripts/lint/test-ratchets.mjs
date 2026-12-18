#!/usr/bin/env node
// Measures the test ratchets (scripts/lint/test-ratchet-rules.mjs) and
// prints each rule's total next to its baseline in test-ratchets.json.
//
//   node scripts/lint/test-ratchets.mjs          report counts
//   node scripts/lint/test-ratchets.mjs --write  lower the baseline to the current counts
//
// --write never raises a budget: a new manual runtime, polling loop or timer
// is fixed in the test, not absorbed into the baseline.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'

import { TEST_RATCHET_BASELINE_PATH, testRatchetPlugin, testRatchetRules } from './test-ratchet-rules.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const rules = Object.keys(testRatchetPlugin.rules)

const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['tests/**/*.ts', 'packages/*/tests/**/*.ts', 'packages/test-support/src/**/*.ts', 'apps/*/tests/**/*.ts'],
      languageOptions: { parser: tseslint.parser },
      plugins: { 'watchtower-tests': testRatchetPlugin },
      // An empty baseline reports every occurrence, so the reports are the counts.
      rules: testRatchetRules({}),
    },
  ],
})

const counts = Object.fromEntries(rules.map(rule => [rule, {}]))
for (const result of await eslint.lintFiles([
  'tests/**/*.ts',
  'packages/*/tests/**/*.ts',
  'packages/test-support/src/**/*.ts',
  'apps/*/tests/**/*.ts',
])) {
  const file = result.filePath.slice(root.length).replaceAll('\\', '/').replace(/^\/+/, '')
  for (const message of result.messages) {
    if (message.fatal) throw new Error(`${file}: ${message.message}`)
    const rule = message.ruleId?.replace('watchtower-tests/', '')
    if (!rule || !(rule in counts) || message.messageId !== 'exceeded') continue
    counts[rule][file] = (counts[rule][file] ?? 0) + 1
  }
}

const path = fileURLToPath(TEST_RATCHET_BASELINE_PATH)
const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
const total = record => Object.values(record ?? {}).reduce((sum, count) => sum + count, 0)
const raised = []
for (const rule of rules) {
  const before = previous?.[rule]
  console.log(`${rule}: ${total(counts[rule])} (baseline ${before ? total(before) : 'none'})`)
  if (!before) continue
  for (const [file, count] of Object.entries(counts[rule])) {
    if (count > (before[file] ?? 0)) raised.push(`${rule} ${file}: ${before[file] ?? 0} -> ${count}`)
  }
}

if (process.argv.includes('--write')) {
  if (raised.length > 0) {
    console.error(`Refusing to raise budgets:\n  ${raised.join('\n  ')}`)
    process.exitCode = 1
  } else {
    const sorted = Object.fromEntries(
      rules.map(rule => [
        rule,
        Object.fromEntries(Object.entries(counts[rule]).sort(([a], [b]) => a.localeCompare(b))),
      ]),
    )
    writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`)
    console.log(`Wrote ${path}`)
  }
}
