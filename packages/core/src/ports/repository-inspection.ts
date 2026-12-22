import {
  type ForgeRemote,
  forgePullRequestUrl,
  parseForgePullRequestUrl,
  recognizeForgeRemote,
} from '@watchtower/shared/schemas/forges'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { YieldRepoGroup } from '../analytics/attribution/yield-calculation.js'
import type { ProjectSummary, SessionSummary } from '../domain/observations/types.js'

/** Shared by subdirectories and linked worktrees. */
export type RepoIdentity = {
  readonly key: string
  readonly gitDir: string
}

export type CommitInfo = {
  readonly sha: string
  readonly timestamp: Date
  readonly inMain: boolean | null
  readonly wasReverted: boolean | null
  readonly inspectionIssues?: readonly InspectionIssue[]
}

/** A pull request that a commit on the main reference says it merged. */
export type MergedPullRequest = {
  readonly number: number
  readonly sha: string
  readonly timestamp: Date
  readonly wasReverted: boolean
}

export type LinkedPullRequest = MergedPullRequest & { readonly url: string }

export type InspectionIssue = { readonly operation: string; readonly message: string }

export type InspectionRange = { readonly start: Date; readonly end: Date; readonly observedAt?: Date }

export class RepositoryInspectionError extends Schema.TaggedError<RepositoryInspectionError>()(
  'RepositoryInspectionError',
  { operation: Schema.String, message: Schema.String },
) {}

export class RepositoryInspection extends Context.Service<
  RepositoryInspection,
  {
    readonly resolveIdentity: (directory: string) => Effect.Effect<RepoIdentity, RepositoryInspectionError>
    readonly getMainBranch: (directory: string) => Effect.Effect<string, RepositoryInspectionError>
    readonly getCommitFacts: (
      directory: string,
      range: InspectionRange,
      mainBranch: string | null,
    ) => Effect.Effect<readonly CommitInfo[], RepositoryInspectionError>
    readonly getMergedPullRequests: (
      directory: string,
      range: InspectionRange,
      mainBranch: string,
      remote: ForgeRemote,
    ) => Effect.Effect<readonly MergedPullRequest[], RepositoryInspectionError>
  }
>()('watchtower/application/RepositoryInspection') {}

function linkedForgeRemote(sessions: readonly SessionSummary[]): ForgeRemote | null {
  for (const session of sessions) {
    const remote = session.repoUrl && session.prLinks?.length ? recognizeForgeRemote(session.repoUrl) : null
    if (remote && session.prLinks?.some(url => parseForgePullRequestUrl(remote, url) !== null)) return remote
  }
  return null
}

function linkedPullRequests(
  session: SessionSummary,
  remote: ForgeRemote,
  merged: readonly MergedPullRequest[],
): readonly LinkedPullRequest[] {
  const linked = new Set(session.prLinks?.map(url => parseForgePullRequestUrl(remote, url)))
  return merged
    .filter(merge => linked.has(merge.number))
    .map(merge => ({ ...merge, url: forgePullRequestUrl(remote, merge.number) }))
}

/** A failed inspection must not read as "nothing delivered". */
export const inspectYieldProjects = Effect.fn('inspectYieldProjects')(function* (
  projects: readonly ProjectSummary[],
  range: InspectionRange,
): Effect.fn.Return<readonly YieldRepoGroup[], never, RepositoryInspection> {
  const inspection = yield* RepositoryInspection
  const identities = new Map<string, RepoIdentity | null>()
  const groups = new Map<
    string,
    {
      commits: readonly CommitInfo[]
      sessions: SessionSummary[]
      projectNames: string[]
      mainRef: string | null
      inspectionIssues: InspectionIssue[]
      inspected: boolean
      directory: string | null
    }
  >()

  for (const project of projects) {
    const directory = project.projectPath
    let identity: RepoIdentity | null = null
    if (directory) {
      if (identities.has(directory)) {
        identity = identities.get(directory) ?? null
      } else {
        identity = yield* inspection
          .resolveIdentity(directory)
          .pipe(Effect.catchTag('RepositoryInspectionError', () => Effect.succeed(null)))
        identities.set(directory, identity)
      }
    }
    const key = identity?.key ?? directory ?? project.project
    let group = groups.get(key)
    if (!group) {
      let commits: readonly CommitInfo[] = []
      let mainRef: string | null = null
      let inspected = false
      const inspectionIssues: InspectionIssue[] = []
      if (identity) {
        mainRef = yield* inspection.getMainBranch(identity.gitDir).pipe(
          Effect.catchTag('RepositoryInspectionError', () => {
            inspectionIssues.push({
              operation: 'main-reference',
              message: 'The local main reference could not be resolved.',
            })
            return Effect.succeed(null)
          }),
        )
        commits = yield* inspection.getCommitFacts(identity.gitDir, range, mainRef).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              inspected = true
            }),
          ),
          Effect.catchTag('RepositoryInspectionError', () => {
            inspectionIssues.push({
              operation: 'commit-history',
              message: 'Local commit history could not be inspected.',
            })
            return Effect.succeed([])
          }),
        )
      } else {
        inspectionIssues.push({
          operation: 'repository-identity',
          message: directory
            ? 'The session directory could not be identified as an available Git work tree.'
            : 'The session has no recorded working directory.',
        })
      }
      group = {
        commits,
        sessions: [],
        projectNames: [],
        mainRef,
        inspectionIssues,
        inspected,
        directory: identity?.gitDir ?? null,
      }
      groups.set(key, group)
    }
    group.sessions.push(...project.sessions)
    group.projectNames.push(...project.sessions.map(() => project.project))
  }

  return yield* Effect.forEach([...groups.values()], group =>
    Effect.gen(function* () {
      const forgeRemote = linkedForgeRemote(group.sessions)
      if (!forgeRemote || !group.directory || group.mainRef === null || !group.inspected) return group
      const merged = yield* inspection.getMergedPullRequests(group.directory, range, group.mainRef, forgeRemote).pipe(
        Effect.catchTag('RepositoryInspectionError', () => {
          group.inspectionIssues.push({
            operation: 'merged-pull-requests',
            message: 'Merged pull requests could not be read from the main history.',
          })
          return Effect.succeed([])
        }),
      )
      return {
        ...group,
        linkedPullRequests: group.sessions.map(session => linkedPullRequests(session, forgeRemote, merged)),
      }
    }),
  )
})
