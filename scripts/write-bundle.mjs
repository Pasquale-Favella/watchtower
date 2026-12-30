import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { build } from 'esbuild'

const isSame = (path, contents) => {
  try {
    return readFileSync(path).equals(contents)
  } catch {
    return false
  }
}

/** Builds into `outdir` without ever leaving a file missing or half written: a running server may be loading them. */
export async function writeBundle(options) {
  const { outputFiles } = await build({ ...options, write: false })
  mkdirSync(options.outdir, { recursive: true })
  for (const { path, contents } of outputFiles) {
    if (isSame(path, contents)) continue
    const partial = `${path}.${process.pid}`
    writeFileSync(partial, contents)
    renameSync(partial, path)
  }
  const current = new Set(outputFiles.map(file => basename(file.path)))
  for (const name of readdirSync(options.outdir))
    if (name.endsWith('.js') && !current.has(name)) rmSync(join(options.outdir, name))
}
