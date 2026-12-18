#!/usr/bin/env node
// Type-checks every TypeScript project of the workspace, or of the package directories given as arguments, with the
// native TypeScript 7 compiler, the one type checker of the repository (ADR 0058). Projects run in parallel: each
// tsgo process is itself multi-threaded, so a handful at a time is enough to keep the machine busy.
//
// Usage: node scripts/typecheck.mjs [directory...]
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The `typescript` package that typescript-eslint parses with also ships a `tsc` bin; resolve TypeScript 7's.
const tsc = join(
  dirname(createRequire(join(root, 'package.json')).resolve('@typescript/native/package.json')),
  'bin',
  'tsc',
)

/** Project files that only hold shared options, references or lint fixtures check nothing on their own. */
function checksSources(path) {
  const name = path.split(/[\\/]/).pop()
  if (name === 'tsconfig.base.json' || name.startsWith('tsconfig.effect-probe-')) return false
  const config = JSON.parse(readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, ''))
  return !(Array.isArray(config.files) && config.files.length === 0 && config.references)
}

function projectsIn(directory) {
  return readdirSync(directory)
    .filter(name => /^tsconfig(\..+)?\.json$/.test(name))
    .sort()
    .map(name => join(directory, name))
    .filter(checksSources)
}

function workspaceDirectories() {
  const packages = ['apps', 'packages'].flatMap(group =>
    readdirSync(join(root, group)).map(name => join(root, group, name)),
  )
  return [root, ...packages]
}

function check(project) {
  return new Promise(done => {
    const child = spawn(process.execPath, [tsc, '--noEmit', '-p', project], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', chunk => (output += chunk))
    child.stderr.on('data', chunk => (output += chunk))
    child.on('close', code => done({ project, ok: code === 0, output }))
  })
}

const arguments_ = process.argv.slice(2)
const directories = arguments_.length > 0 ? arguments_.map(directory => resolve(directory)) : workspaceDirectories()
const pending = directories.flatMap(projectsIn)
const results = []
const lanes = Array.from(
  { length: Math.max(1, Math.min(pending.length, Math.floor(availableParallelism() / 2))) },
  async () => {
    for (let project = pending.shift(); project; project = pending.shift()) results.push(await check(project))
  },
)
await Promise.all(lanes)

const label = project => relative(root, project).split('\\').join('/')
for (const result of results.sort((a, b) => a.project.localeCompare(b.project))) {
  console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${label(result.project)}`)
  if (result.output.trim()) console.log(result.output.trimEnd())
}
const failed = results.filter(result => !result.ok)
if (failed.length > 0) {
  console.error(`\nType errors in ${failed.map(result => label(result.project)).join(', ')}`)
  process.exit(1)
}
