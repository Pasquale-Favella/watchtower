import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import electron from 'electron'
import { build } from 'vite'

// Playwright fails by itself when a page it watches dies, so this program runs without it.
test('small images show their screens, and the app survives when the process that draws them keeps dying', async () => {
  test.setTimeout(90_000)
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-design-'))
  try {
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        ssr: resolve('e2e/fixtures/design-capture-program.ts'),
        outDir: directory,
        emptyOutDir: true,
        rollupOptions: { external: ['electron'], output: { format: 'es', entryFileNames: 'main.mjs' } },
      },
    })
    const program = spawn(electron as unknown as string, [
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      `--user-data-dir=${join(directory, 'profile')}`,
      join(directory, 'main.mjs'),
    ])
    let output = ''
    program.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    program.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    const deadline = setTimeout(() => program.kill('SIGKILL'), 60_000)
    const [code, signal] = (await once(program, 'exit')) as [number | null, string | null]
    clearTimeout(deadline)
    expect({ code, signal }, output).toEqual({ code: 0, signal: null })
    const result: unknown = JSON.parse(/^RESULT (.*)$/m.exec(output)?.[1] ?? 'null')
    expect(result).toMatchObject({ problems: [], missing: 'Failure', refused: 'blank', survivors: true })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
