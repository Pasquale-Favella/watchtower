import {
  type ForgePullRequestAdapter,
  ForgePullRequestAdapters,
  type ForgeTarget,
} from '@watchtower/core/ports/forge-pull-requests'
import { CommandRunner } from '@watchtower/core/ports/process'
import { SourceControlSettingsStore } from '@watchtower/core/ports/source-control-settings'
import { type WorkspacePullRequestError, WorkspacePullRequests } from '@watchtower/core/ports/workspace-pull-requests'
import { forgeDefinition, recognizeForgeRemote } from '@watchtower/shared/schemas/forges'
import type {
  WorkspacePullRequestDetail,
  WorkspacePullRequestRepository,
} from '@watchtower/shared/schemas/workspace-pull-requests'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { forgeFailure, runForgeCommand } from './forges/process.js'

/** Remote URLs of a checkout, `origin` first. */
export function parseRemoteConfig(output: string): readonly { readonly name: string; readonly url: string }[] {
  const remotes = output.split(/\r?\n/).flatMap(line => {
    const match = /^remote\.(.+)\.url\s+(\S.*)$/.exec(line.trim())
    return match?.[1] && match[2] ? [{ name: match[1], url: match[2].trim() }] : []
  })
  return [...remotes.filter(remote => remote.name === 'origin'), ...remotes.filter(remote => remote.name !== 'origin')]
}

const sameRepository = (target: ForgeTarget, expected: WorkspacePullRequestRepository) =>
  target.kind === expected.kind &&
  target.host.toLowerCase() === expected.host.toLowerCase() &&
  target.repository.toLowerCase() === expected.nameWithOwner.toLowerCase()

/**
 * Routes each pull request operation to the forge the checkout's remote points at (ADR 0050). Settings › Source
 * control decide which forge a self-hosted host belongs to, whether a host is turned off and which credentials reach
 * it; they are read again on every operation so a change applies at once.
 */
export const WorkspacePullRequestsLive = Layer.effect(
  WorkspacePullRequests,
  Effect.gen(function* () {
    const settings = yield* SourceControlSettingsStore
    const adapters = yield* ForgePullRequestAdapters
    const runner = yield* CommandRunner

    const git = (root: string, args: readonly string[]) =>
      runForgeCommand(root, 'git', args, { accepted: [0, 1], classify: () => 'unavailable' }).pipe(
        Effect.provideService(CommandRunner, runner),
      )

    const resolve = Effect.fn('WorkspacePullRequests.resolve')(function* (root: string) {
      const configured = yield* settings.configuredHosts
      const remotes = parseRemoteConfig(yield* git(root, ['config', '--get-regexp', '^remote\\..*\\.url$']))
      for (const remote of remotes) {
        const recognized = recognizeForgeRemote(remote.url, configured)
        if (!recognized) continue
        const credentials = yield* settings
          .credentials(recognized.kind, recognized.host)
          .pipe(Effect.mapError(() => forgeFailure('failed')))
        if (!credentials.enabled) return yield* forgeFailure('disabled')
        const target: ForgeTarget = { ...recognized, root, remoteName: remote.name, credentials }
        return { target, adapter: adapters[recognized.kind] }
      }
      return yield* forgeFailure('unsupported')
    })

    const resolveExpected = Effect.fnUntraced(function* (root: string, expected: WorkspacePullRequestRepository) {
      const resolved = yield* resolve(root)
      if (!sameRepository(resolved.target, expected)) return yield* forgeFailure('conflict')
      return resolved
    })

    const require = (allowed: boolean) => (allowed ? Effect.void : forgeFailure('unsupported'))
    const capabilities = (adapter: ForgePullRequestAdapter) => forgeDefinition(adapter.kind).capabilities
    const identity = (target: ForgeTarget): WorkspacePullRequestRepository => ({
      kind: target.kind,
      host: target.host,
      nameWithOwner: target.repository,
    })

    const detailOf = Effect.fnUntraced(function* (
      target: ForgeTarget,
      adapter: ForgePullRequestAdapter,
      number: number,
    ): Effect.fn.Return<WorkspacePullRequestDetail, WorkspacePullRequestError> {
      const detail = yield* adapter.detail(target, number)
      return { ...detail, repository: target.repository, repositoryIdentity: identity(target) }
    })

    return WorkspacePullRequests.of({
      list: Effect.fn('WorkspacePullRequests.list')(function* (root, request) {
        const { target, adapter } = yield* resolve(root)
        const branch = (yield* git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim() || null
        const header = {
          repository: target.repository,
          repositoryIdentity: identity(target),
          repositoryUrl: target.webUrl,
          currentBranch: branch,
        }
        const { defaultBranch } = yield* adapter.repository(target)
        if (request.currentBranchOnly && !branch) return { ...header, defaultBranch, items: [], truncated: false }
        const listed = yield* adapter.list(target, request, branch)
        return { ...header, defaultBranch, items: listed.items.slice(0, 100), truncated: listed.truncated }
      }),
      detail: Effect.fn('WorkspacePullRequests.detail')(function* (root, number) {
        const { target, adapter } = yield* resolve(root)
        return yield* detailOf(target, adapter, number)
      }),
      checks: Effect.fn('WorkspacePullRequests.checks')(function* (root, number) {
        const { target, adapter } = yield* resolve(root)
        yield* require(capabilities(adapter).checks)
        return yield* adapter.checks(target, number)
      }),
      diff: Effect.fn('WorkspacePullRequests.diff')(function* (root, number, path) {
        const { target, adapter } = yield* resolve(root)
        return yield* adapter.diff(target, number, path)
      }),
      threads: Effect.fn('WorkspacePullRequests.threads')(function* (root, number, cursor) {
        const { target, adapter } = yield* resolve(root)
        yield* require(capabilities(adapter).threads)
        return yield* adapter.threads(target, number, cursor)
      }),
      comment: Effect.fn('WorkspacePullRequests.comment')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        yield* adapter.comment(target, request)
      }),
      review: Effect.fn('WorkspacePullRequests.review')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        const supported = capabilities(adapter)
        yield* require(
          (request.verdict !== 'approve' || supported.approve) &&
            (request.verdict !== 'request-changes' || supported.requestChanges) &&
            (!request.comments?.length || supported.inlineReviewComments),
        )
        if (
          (request.verdict !== 'approve' && !request.body.trim() && !request.comments?.length) ||
          (request.verdict === 'request-changes' && !request.body.trim())
        )
          return yield* forgeFailure('invalid-request')
        const current = yield* adapter.detail(target, request.number)
        if (current.headRevision.toLowerCase() !== request.headRevision.toLowerCase())
          return yield* forgeFailure('conflict')
        yield* adapter.review(target, request)
      }),
      reply: Effect.fn('WorkspacePullRequests.reply')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        yield* require(capabilities(adapter).replyToThreads)
        yield* adapter.reply(target, request)
      }),
      resolveThread: Effect.fn('WorkspacePullRequests.resolveThread')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        yield* require(capabilities(adapter).resolveThreads)
        yield* adapter.resolveThread(target, request)
      }),
      action: Effect.fn('WorkspacePullRequests.action')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        const supported = capabilities(adapter)
        yield* require(
          supported.actions.has(request.action) &&
            (request.action !== 'merge' || supported.mergeMethods.has(request.mergeMethod ?? 'squash')),
        )
        if (request.action === 'merge' && !request.headRevision) return yield* forgeFailure('invalid-request')
        yield* adapter.action(target, request)
      }),
      update: Effect.fn('WorkspacePullRequests.update')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        const supported = capabilities(adapter)
        yield* require(
          (supported.labels || (!request.addLabels?.length && !request.removeLabels?.length)) &&
            (supported.reviewers || (!request.addReviewers?.length && !request.removeReviewers?.length)),
        )
        const changes =
          request.title !== undefined ||
          request.body !== undefined ||
          [request.addLabels, request.removeLabels, request.addReviewers, request.removeReviewers].some(
            list => (list?.length ?? 0) > 0,
          )
        if (!changes) return yield* forgeFailure('invalid-request')
        yield* adapter.update(target, request)
      }),
      create: Effect.fn('WorkspacePullRequests.create')(function* (root, request) {
        const { target, adapter } = yield* resolveExpected(root, request.expectedRepository)
        const number = yield* adapter.create(target, request)
        return yield* detailOf(target, adapter, number)
      }),
    })
  }),
)
