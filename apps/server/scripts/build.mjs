#!/usr/bin/env node
// Dependencies left external load from node_modules, as the shell's packaged app ships them (ADR 0060).
import { readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
/**
 * Reading these as many small files from node_modules delays the first window. Native modules and packages that start
 * their own processes must stay external.
 */
const bundledLibraries = new Set(['@agentclientprotocol/sdk', '@modelcontextprotocol/sdk', 'jszip', 'yaml'])
const bundled = name => name === 'effect' || name.startsWith('@effect/') || bundledLibraries.has(name)
const external = [
  ...Object.keys(pkg.dependencies ?? {})
    .filter(name => !bundled(name))
    .flatMap(name => [name, `${name}/*`]),
  // ws loads these native accelerators only when they are installed.
  'bufferutil',
  'utf-8-validate',
]

// The desktop build passes its own `out/server`.
const outdir = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dist')
rmSync(outdir, { recursive: true, force: true })
await build({
  absWorkingDir: root,
  entryPoints: {
    bin: 'src/bin.ts',
    'db-worker': 'src/workers/entry.ts',
    'workspace-worker': 'src/workers/workspace/entry.ts',
    'checkout-worker': 'src/workers/checkout/entry.ts',
    'ledger-mcp-proxy': 'src/mcp/ledger-proxy-entry.ts',
    'browser-mcp-proxy': 'src/mcp/browser-proxy-entry.ts',
    'orchestrator-mcp-proxy': 'src/mcp/orchestrator-proxy-entry.ts',
    'director-mcp-proxy': 'src/mcp/director-proxy-entry.ts',
  },
  outdir,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external,
  // CommonJS has no import.meta; modules that build a require from it get the bundle file's URL.
  banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
  define: { 'import.meta.url': '__importMetaUrl' },
  logLevel: 'warning',
})
