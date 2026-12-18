import type { ForgePullRequestAdapter } from '@watchtower/core/ports/forge-pull-requests'
import type { CommandRunner } from '@watchtower/core/ports/process'
import type { WorkspacePullRequestError } from '@watchtower/core/ports/workspace-pull-requests'
import type * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'
import type * as HttpClient from 'effect/http/HttpClient'

/** What forge adapters run on: CLIs, private temporary files and HTTPS. */
export type ForgeServices = CommandRunner | FileSystem.FileSystem | HttpClient.HttpClient

type Operation = Exclude<keyof ForgePullRequestAdapter, 'kind'>

/** An adapter whose operations still need `R`; `bindForgeAdapter` supplies it once at construction. */
export type ForgeAdapterWith<R> = Pick<ForgePullRequestAdapter, 'kind'> & {
  readonly [K in Operation]: (
    ...args: Parameters<ForgePullRequestAdapter[K]>
  ) => Effect.Effect<Effect.Success<ReturnType<ForgePullRequestAdapter[K]>>, WorkspacePullRequestError, R>
}

const OPERATIONS: readonly Operation[] = [
  'repository',
  'list',
  'detail',
  'checks',
  'diff',
  'threads',
  'comment',
  'review',
  'reply',
  'resolveThread',
  'action',
  'update',
  'create',
]

export function bindForgeAdapter<R>(
  context: Context.Context<R>,
  adapter: ForgeAdapterWith<R>,
): ForgePullRequestAdapter {
  const bound: Record<string, unknown> = { kind: adapter.kind }
  for (const operation of OPERATIONS) {
    const run = adapter[operation] as (
      ...args: readonly unknown[]
    ) => Effect.Effect<unknown, WorkspacePullRequestError, R>
    bound[operation] = (...args: readonly unknown[]) => Effect.provideContext(run(...args), context)
  }
  return bound as unknown as ForgePullRequestAdapter
}
