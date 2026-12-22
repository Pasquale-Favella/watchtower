// Generates `src/pricing/data/litellm-snapshot.json`, the bundled LiteLLM price catalogue used when a live fetch
// fails (ADR 0010).
// `--check` fails if the bundle has drifted. It needs the network, so it stays out of the blocking merge gate.
// Each value is `[input, output, cacheWrite, cacheRead, fastMultiplier]` in USD per token, `null` when upstream has
// no value.
// Never patch rows here: the bundle must stay reproducible from upstream alone.
// `--input <path-or-url>` replaces the upstream source; `--snapshot <path>` replaces the committed bundle.

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const UPSTREAM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SNAPSHOT_PATH = join(REPO_ROOT, 'src', 'pricing', 'data', 'litellm-snapshot.json')

// LiteLLM's schema documentation block: its literal zero rates would ship as a priced model.
const NON_MODEL_KEYS = new Set(['sample_spec'])

// Mirrors Prettier's `printWidth`, so the generated file passes the format check.
const PRINT_WIDTH = 120

const MAX_LISTED = 20

const FETCH_TIMEOUT_MS = 60_000

/**
 * Mirrors `safePerTokenRate` in `src/pricing/models.ts`, duplicated so the script needs no build step.
 * The $1/token cap stops a stray decimal shift upstream from inflating every figure.
 */
function perTokenRate(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null
  if (n > 1) return 1
  return n
}

/** A multiplier below 1 would ship as a discount nobody published. */
function fastMultiplier(entry) {
  const fast = entry.provider_specific_entry?.fast
  if (typeof fast !== 'number' || !Number.isFinite(fast) || fast < 1) return null
  return fast
}

/** An entry without both rates is dropped: half-priced, its output would look free. */
function toTuple(entry) {
  const input = perTokenRate(entry.input_cost_per_token)
  const output = perTokenRate(entry.output_cost_per_token)
  if (input === null || output === null) return null
  return [
    input,
    output,
    perTokenRate(entry.cache_creation_input_token_cost),
    perTokenRate(entry.cache_read_input_token_cost),
    fastMultiplier(entry),
  ]
}

/**
 * Keeps upstream's key order, because the live path breaks case-insensitive ties by first match.
 * A direct key always wins over a prefix-stripped alias: re-hosters are often listed before the vendor, and their
 * rates would claim the bare name.
 * Keep in step with `fetchAndCachePricingEffect` in `src/pricing/models.ts`, or offline and online prices disagree.
 */
function buildSnapshot(upstream) {
  const entries = new Map()
  const dropped = []
  for (const [key, entry] of Object.entries(upstream)) {
    if (NON_MODEL_KEYS.has(key)) continue
    if (entry === null || typeof entry !== 'object') {
      dropped.push(key)
      continue
    }
    const tuple = toTuple(entry)
    if (tuple === null) {
      dropped.push(key)
      continue
    }
    entries.set(key, tuple)
    const stripped = key.replace(/^[^/]+\//, '')
    if (stripped !== key && !entries.has(stripped)) entries.set(stripped, tuple)
  }
  return { entries, dropped }
}

function rateText(value) {
  return JSON.stringify(value)
}

function serializeSnapshot(entries) {
  const lines = ['{']
  const total = entries.size
  let index = 0
  for (const [key, tuple] of entries) {
    index += 1
    const comma = index < total ? ',' : ''
    const head = `  ${JSON.stringify(key)}: `
    const inline = `${head}[${tuple.map(rateText).join(', ')}]${comma}`
    if (inline.length <= PRINT_WIDTH) {
      lines.push(inline)
      continue
    }
    lines.push(`${head}[`)
    lines.push(tuple.map(v => `    ${rateText(v)}`).join(',\n'))
    lines.push(`  ]${comma}`)
  }
  lines.push('}')
  return `${lines.join('\n')}\n`
}

function parseArgs(argv) {
  const options = { check: false, input: UPSTREAM_URL, snapshot: DEFAULT_SNAPSHOT_PATH }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--check') {
      options.check = true
    } else if (arg === '--input') {
      const value = argv[i + 1]
      if (value === undefined) throw new Error('--input needs a path or URL')
      options.input = value
      i += 1
    } else if (arg === '--snapshot') {
      const value = argv[i + 1]
      if (value === undefined) throw new Error('--snapshot needs a path')
      options.snapshot = value
      i += 1
    } else {
      throw new Error(
        `Unknown argument "${arg}". Usage: bundle-litellm.mjs [--check] [--input <path-or-url>] [--snapshot <path>]`,
      )
    }
  }
  return options
}

/** A Windows clone with `core.autocrlf=true` checks the bundle out as CRLF, which is not drift. */
function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, '\n')
}

async function readUpstream(source) {
  if (!/^https?:\/\//i.test(source)) return readFile(source, 'utf-8')
  const response = await fetch(source, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${source}`)
  return response.text()
}

function diffSnapshot(previous, next) {
  const added = []
  const removed = []
  const changed = []
  for (const [key, tuple] of next) {
    const before = previous.get(key)
    if (before === undefined) added.push(key)
    else if (JSON.stringify(before) !== JSON.stringify(tuple)) changed.push([key, before, tuple])
  }
  for (const [key, tuple] of previous) if (!next.has(key)) removed.push([key, tuple])
  return { added, removed, changed }
}

function report(label, lines, total) {
  for (const line of lines.slice(0, MAX_LISTED)) console.log(`  ${label} ${line}`)
  if (total > MAX_LISTED) console.log(`  ${label} … and ${total - MAX_LISTED} more`)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const snapshotLabel = relative(REPO_ROOT, options.snapshot).split('\\').join('/')

  let raw
  try {
    raw = await readUpstream(options.input)
  } catch (cause) {
    // In --check mode an unread catalogue must fail: nothing proves the bundle is current.
    console.error(`[pricing:bundle] could not read ${options.input}: ${cause.message ?? cause}`)
    process.exitCode = 1
    return
  }

  let upstream
  try {
    upstream = JSON.parse(raw)
  } catch (cause) {
    console.error(`[pricing:bundle] ${options.input} is not valid JSON: ${cause.message ?? cause}`)
    process.exitCode = 1
    return
  }
  if (upstream === null || typeof upstream !== 'object' || Array.isArray(upstream)) {
    console.error(`[pricing:bundle] ${options.input} is not a JSON object of model entries`)
    process.exitCode = 1
    return
  }

  const { entries, dropped } = buildSnapshot(upstream)
  const serialized = serializeSnapshot(entries)
  const committed = await readFile(options.snapshot, 'utf-8').catch(() => null)
  let previous = new Map()
  if (committed !== null) {
    try {
      previous = new Map(Object.entries(JSON.parse(committed)))
    } catch (cause) {
      console.error(`[pricing:bundle] ${snapshotLabel} is not valid JSON: ${cause.message ?? cause}`)
      process.exitCode = 1
      return
    }
  }
  const { added, removed, changed } = diffSnapshot(previous, entries)

  const upstreamKeys = Object.keys(upstream).length
  const aliases = entries.size - upstreamKeys + dropped.length + NON_MODEL_KEYS.size
  console.log(`[pricing:bundle] source      ${options.input}`)
  console.log(`[pricing:bundle] upstream    ${upstreamKeys} keys`)
  console.log(`[pricing:bundle] written     ${entries.size} entries (${aliases} provider-prefix-stripped aliases)`)
  console.log(`[pricing:bundle] dropped     ${dropped.length} entries with an unusable input/output rate`)
  if (committed === null) {
    console.log(`[pricing:bundle] no committed ${snapshotLabel} to diff against`)
  } else {
    console.log(
      `[pricing:bundle] diff        +${added.length} added, -${removed.length} removed, ~${changed.length} changed (vs committed ${snapshotLabel})`,
    )
    for (const [key, before, after] of changed.slice(0, MAX_LISTED)) {
      console.log(`  ~ ${key}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
    }
    if (changed.length > MAX_LISTED) console.log(`  ~ … and ${changed.length - MAX_LISTED} more changed`)
    report(
      '+',
      added.map(k => `${k} ${JSON.stringify(entries.get(k))}`),
      added.length,
    )
    report(
      '-',
      removed.map(([k, t]) => `${k} ${JSON.stringify(t)}`),
      removed.length,
    )
  }

  if (options.check) {
    if (normalizeLineEndings(serialized) === (committed === null ? null : normalizeLineEndings(committed))) {
      console.log(`[pricing:bundle] OK          ${snapshotLabel} matches upstream`)
      return
    }
    console.error(`[pricing:bundle] DRIFT       ${snapshotLabel} differs from upstream. Run: npm run pricing:bundle`)
    process.exitCode = 1
    return
  }

  await writeFile(options.snapshot, serialized)
  console.log(`[pricing:bundle] wrote       ${snapshotLabel}`)
}

try {
  await main()
} catch (cause) {
  console.error(`[pricing:bundle] ${cause?.message ?? cause}`)
  process.exitCode = 2
}
