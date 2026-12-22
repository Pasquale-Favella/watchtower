import * as Effect from 'effect/Effect'

import { CommandRunner } from '../../ports/process.js'

const GIT_TIMEOUT_MS = 2_000

/**
 * Never fails: a missing directory, repository, remote or git, and a timeout, all give `undefined`.
 */
export const getRepoUrlEffect = Effect.fnUntraced(function* (
  cwd: string,
): Effect.fn.Return<string | undefined, never, CommandRunner> {
  const runner = yield* CommandRunner
  return yield* runner.run('git', ['remote', 'get-url', 'origin'], { cwd, timeoutMs: GIT_TIMEOUT_MS }).pipe(
    Effect.map(result => (result.exitCode === 0 ? result.stdout.trim() || undefined : undefined)),
    Effect.catch(() => Effect.succeed(undefined)),
  )
})

/** For example, `git@github.com:user/repo.git` becomes `github.com/user/repo`. */
export function shortenRepoUrl(url: string): string {
  let s = url.trim()
  s = s.replace(/^https?:\/\//, '')
  s = s.replace(/^ssh:\/\//, '')
  s = s.replace(/^git:\/\//, '')
  s = s.replace(/^[a-zA-Z0-9._-]+@([^:]+):/, '$1/')
  // Drops `user:pass@` credentials.
  s = s.replace(/^[^@/]+@/, '')
  s = s.replace(/\.git$/, '')
  return s
}
