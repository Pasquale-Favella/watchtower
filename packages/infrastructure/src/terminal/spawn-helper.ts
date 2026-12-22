import { chmodSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { posix } from 'node:path'

import { isExecutable } from '../process/executable.js'

/** The file operations the repair needs, injectable because Windows has no execute bits to test with. */
export interface SpawnHelperFiles {
  readonly exists: (file: string) => boolean
  readonly isExecutable: (file: string) => boolean
  readonly chmod: (file: string, mode: number) => void
}

export interface SpawnHelperSource {
  readonly platform: NodeJS.Platform
  readonly arch: string
  /** The installed node-pty package, which may be inside `app.asar`. */
  readonly packageDirectory: () => string
  readonly files: SpawnHelperFiles
}

const installed: SpawnHelperSource = {
  platform: process.platform,
  arch: process.arch,
  packageDirectory: () => posix.dirname(createRequire(import.meta.url).resolve('node-pty/package.json')),
  files: { exists: existsSync, isExecutable, chmod: chmodSync },
}

/**
 * macOS: node-pty starts every shell through a `spawn-helper` binary, which its npm package ships without the execute
 * bit, so each spawn would fail. Returns a function that adds the missing bit before a spawn. It throws when it cannot,
 * and checks again on the next call until it has succeeded once.
 */
export function makeSpawnHelperRepair({ platform, arch, packageDirectory, files }: SpawnHelperSource = installed) {
  let ready = platform !== 'darwin'
  return (): void => {
    if (ready) return
    // node-pty is unpacked from the archive, and it runs the helper from there.
    const root = packageDirectory().replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
    // node-pty's own lookup order. The helper is the one beside the native binding it loads.
    const directory = ['build/Release', 'build/Debug', `prebuilds/${platform}-${arch}`]
      .map(candidate => posix.join(root, candidate))
      .find(candidate => files.exists(posix.join(candidate, 'pty.node')))
    // Without a binding node-pty cannot load, and its own error says so.
    if (directory === undefined) return
    const helper = posix.join(directory, 'spawn-helper')
    if (!files.isExecutable(helper)) files.chmod(helper, 0o755)
    ready = true
  }
}
