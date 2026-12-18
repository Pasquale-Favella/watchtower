import { win32 } from 'node:path'

import { CommandRunner } from '@watchtower/core/ports/process'
import * as Effect from 'effect/Effect'

import { type MaintenanceHost, resolveShimTarget } from './host.js'

const CMD_UNSAFE = /[%!&|^<>()"\p{Cc}]/u
const WINDOWS_SHIM = /\.(?:cmd|bat)$/i

interface Launch {
  readonly executable: string
  readonly args: readonly string[]
}

export function resolveMaintenanceExecutable(host: MaintenanceHost, command: string): string | null {
  return /[/\\]/.test(command) ? command : host.which(command)
}

function managerEntry(host: MaintenanceHost, shim: string): string | null {
  const manager = win32.basename(shim, win32.extname(shim)).toLowerCase()
  if (manager !== 'npm' && manager !== 'pnpm' && manager !== 'yarn') return null
  const target = resolveShimTarget(shim, host)
  if (target && /\.[cm]?js$/i.test(target)) return target
  if (manager !== 'npm') return null
  const dir = win32.dirname(shim)
  return (
    [win32.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), win32.join(dir, 'npm-cli.js')].find(host.exists) ??
    null
  )
}

export function resolveMaintenanceLaunch(
  host: MaintenanceHost,
  command: string,
  args: readonly string[],
): Launch | null {
  const resolved = resolveMaintenanceExecutable(host, command)
  if (host.platform !== 'win32') return { executable: resolved ?? command, args }
  // A bare command could resolve to a shim after validation. Require a concrete Windows launcher.
  if (!resolved) return null
  if (!WINDOWS_SHIM.test(resolved)) {
    return /\.exe$/i.test(resolved) ? { executable: resolved, args } : null
  }

  const entry = managerEntry(host, resolved)
  if (entry) {
    const localNode = win32.join(win32.dirname(resolved), 'node.exe')
    const node = host.exists(localNode) ? localNode : host.which('node')
    if (node && /\.exe$/i.test(node)) {
      return { executable: node, args: [entry, ...args] }
    }
  }

  if ([resolved, ...args].some(arg => CMD_UNSAFE.test(arg) || (/\s/u.test(arg) && arg.endsWith('\\')))) {
    return null
  }
  // The leading CALL keeps cmd from stripping the first and last quotes that Node adds for spaces.
  const shell = host.env.SystemRoot ? win32.join(host.env.SystemRoot, 'System32', 'cmd.exe') : 'cmd.exe'
  return { executable: shell, args: ['/d', '/v:off', '/c', 'call', resolved, ...args] }
}

/** Runs the resolved launch and leaves exit-code interpretation to the caller. */
export const probeMaintenanceCommand = Effect.fn('probeMaintenanceCommand')(function* (
  host: MaintenanceHost,
  command: string,
  args: readonly string[],
  options: { readonly env?: Record<string, string>; readonly timeoutMs?: number } = {},
) {
  const launch = resolveMaintenanceLaunch(host, command, args)
  if (!launch) return null
  const runner = yield* CommandRunner
  return yield* runner
    .run(launch.executable, launch.args, {
      timeoutMs: options.timeoutMs ?? 15_000,
      ...(options.env ? { env: options.env, extendEnv: true } : {}),
    })
    .pipe(Effect.catch(() => Effect.succeed(null)))
})
