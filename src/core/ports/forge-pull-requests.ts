import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

import type { ForgeHostCredentials } from '@/core/ports/source-control-settings.js'
import type { WorkspacePullRequestError } from '@/core/ports/workspace-pull-requests.js'
import type { ForgeKind, ForgeRemote } from '@/shared/schemas/forges.js'
import type * as Requests from '@/shared/schemas/workspace-pull-requests.js'

/** A checkout resolved to its forge repository, with the credentials the user configured for that host. */
export interface ForgeTarget extends ForgeRemote {
  /** The checkout root every CLI runs in. */
  readonly root: string
  readonly remoteName: string
  readonly credentials: ForgeHostCredentials
}

type Op<A> = Effect.Effect<A, WorkspacePullRequestError>

/**
 * One forge's pull request operations. The router resolves the target, refuses disabled hosts, operations the forge's
 * capabilities exclude and mutations whose expected repository differs, so an adapter only talks to its forge.
 */
export interface ForgePullRequestAdapter {
  readonly kind: ForgeKind
  /** Repository facts the list header shows; `currentBranch` is read by the router. */
  readonly repository: (target: ForgeTarget) => Op<{ readonly defaultBranch: string | null }>
  readonly list: (
    target: ForgeTarget,
    request: Requests.WorkspacePullRequestListRequest,
    currentBranch: string | null,
  ) => Op<{ readonly items: readonly Requests.WorkspacePullRequestSummary[]; readonly truncated: boolean }>
  readonly detail: (target: ForgeTarget, number: number) => Op<ForgePullRequestDetail>
  readonly checks: (target: ForgeTarget, number: number) => Op<Requests.WorkspacePullRequestChecks>
  readonly diff: (target: ForgeTarget, number: number, path?: string) => Op<Requests.WorkspacePullRequestDiff>
  readonly threads: (target: ForgeTarget, number: number, cursor?: string) => Op<Requests.WorkspacePullRequestThreads>
  readonly comment: (target: ForgeTarget, request: Requests.WorkspacePullRequestCommentRequest) => Op<void>
  /** The router already checked that the head revision is current. */
  readonly review: (target: ForgeTarget, request: Requests.WorkspacePullRequestReviewRequest) => Op<void>
  readonly reply: (target: ForgeTarget, request: Requests.WorkspacePullRequestThreadReplyRequest) => Op<void>
  readonly resolveThread: (
    target: ForgeTarget,
    request: Requests.WorkspacePullRequestThreadResolutionRequest,
  ) => Op<void>
  readonly action: (target: ForgeTarget, request: Requests.WorkspacePullRequestActionRequest) => Op<void>
  readonly update: (target: ForgeTarget, request: Requests.WorkspacePullRequestUpdateRequest) => Op<void>
  /** Returns the number of the created pull request. */
  readonly create: (target: ForgeTarget, request: Requests.WorkspacePullRequestCreateRequest) => Op<number>
}

/** A detail without the fields the router adds (repository identity and forge). */
export type ForgePullRequestDetail = Omit<Requests.WorkspacePullRequestDetail, 'repository' | 'repositoryIdentity'>

export class ForgePullRequestAdapters extends Context.Service<
  ForgePullRequestAdapters,
  Readonly<Record<ForgeKind, ForgePullRequestAdapter>>
>()('watchtower/core/ForgePullRequestAdapters') {}
