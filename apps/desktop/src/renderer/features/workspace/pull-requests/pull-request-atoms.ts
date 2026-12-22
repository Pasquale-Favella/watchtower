import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'

import type { PullRequestCommand, PullRequestInput } from './lib.js'
import { PULL_REQUESTS_KEY, pullRequestsKey } from './pull-request-refresh-atoms.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)
type RuntimeServices = typeof runtime extends Atom.AtomRuntime<infer R, unknown> ? R : never

export type PullRequestReadAtom<A> = Atom.Atom<AsyncResult.AsyncResult<A, unknown>>

/** Keyed by the request's JSON; rereads whenever its checkout's pull requests refresh. */
function pullRequestReads<Request extends Parameters<typeof pullRequestsKey>[0], A, E>(
  read: (request: Request) => Effect.Effect<A, E, RuntimeServices>,
): (key: string) => PullRequestReadAtom<A> {
  return Atom.family((key: string): PullRequestReadAtom<A> => {
    const request = JSON.parse(key) as Request
    return windowRuntime.withReactivity([PULL_REQUESTS_KEY, pullRequestsKey(request)])(runtime.atom(read(request)))
  })
}

export const pullRequestListQueryAtom = pullRequestReads((request: PullRequestInput<'pull-requests:list'>) =>
  Effect.flatMap(ApplicationClient, client => client('pull-requests:list', request)),
)
export const pullRequestDetailQueryAtom = pullRequestReads((request: PullRequestInput<'pull-requests:detail'>) =>
  Effect.flatMap(ApplicationClient, client => client('pull-requests:detail', request)),
)
export const pullRequestChecksQueryAtom = pullRequestReads((request: PullRequestInput<'pull-requests:checks'>) =>
  Effect.flatMap(ApplicationClient, client => client('pull-requests:checks', request)),
)
export const pullRequestDiffQueryAtom = pullRequestReads((request: PullRequestInput<'pull-requests:diff'>) =>
  Effect.flatMap(ApplicationClient, client => client('pull-requests:diff', request)),
)
export const pullRequestThreadsQueryAtom = pullRequestReads((request: PullRequestInput<'pull-requests:threads'>) =>
  Effect.flatMap(ApplicationClient, client => client('pull-requests:threads', request)),
)

/** Not polled, unlike the reads above: the forge is contacted only when the user asks. */
export const pullRequestByUrlQueryAtom = Atom.family((url: string) =>
  runtime.atom(Effect.flatMap(ApplicationClient, client => client('pull-requests:byUrl', { url }))),
)

export const pullRequestCreateAtom = () =>
  runtime.fn<PullRequestInput<'pull-requests:create'>>()(
    request => Effect.flatMap(ApplicationClient, client => client('pull-requests:create', request)),
    { concurrent: true },
  )
export const pullRequestCommandAtom = () =>
  runtime.fn<PullRequestCommand>()(
    command =>
      Effect.flatMap(ApplicationClient, client => {
        switch (command.tag) {
          case 'pull-requests:comment':
            return client(command.tag, command.request)
          case 'pull-requests:review':
            return client(command.tag, command.request)
          case 'pull-requests:reply':
            return client(command.tag, command.request)
          case 'pull-requests:resolveThread':
            return client(command.tag, command.request)
          case 'pull-requests:action':
            return client(command.tag, command.request)
          case 'pull-requests:update':
            return client(command.tag, command.request)
        }
      }),
    { concurrent: true },
  )
