import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

import { CommandRunner } from '@watchtower/core/ports/process'
import {
  type CommitInfo,
  type InspectionRange,
  type MergedPullRequest,
  RepositoryInspection,
  RepositoryInspectionError,
} from '@watchtower/core/ports/repository-inspection'
import { type ForgeRemote, mergedPullRequestNumber, revertedPullRequestNumber } from '@watchtower/shared/schemas/forges'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { makeGitRunner } from '../filesystem/git-runner.js'

/** Every message mergedPullRequestNumber and revertedPullRequestNumber can read, so Git leaves the rest out. */
const PULL_REQUEST_MESSAGE_PATTERNS = [
  '\\(#[0-9]+\\)',
  '^Merge pull request #[0-9]+',
  '^See merge request ',
  '\\(pull request #[0-9]+\\)',
  '^Merged PR [0-9]+: ',
  '^Reverts ',
  '^This reverts ',
]
const SAFE_REF_PATTERN = /^(?!-)[A-Za-z0-9._/-]+$/

function inspectionError(operation: string, message: string): RepositoryInspectionError {
  return new RepositoryInspectionError({ operation, message })
}

function revertedCommits(messages: string): (sha: string) => boolean {
  const reverted = Array.from(messages.matchAll(/This reverts commit ([0-9a-f]{7,40})/g), match =>
    (match[1] ?? '').toLowerCase(),
  )
  return sha => reverted.some(prefix => sha.toLowerCase().startsWith(prefix))
}

function makeLiveInspection(runner: CommandRunner['Service']): RepositoryInspection['Service'] {
  const { gitText } = makeGitRunner(runner)
  const runGit = (args: readonly string[], cwd: string) =>
    gitText(cwd, args).pipe(
      Effect.map(output => output.trim()),
      Effect.mapError(error => inspectionError(args[0] ?? 'git', error.message)),
    )

  const resolveIdentity = Effect.fn('RepositoryInspection.resolveIdentity')(function* (
    directory: string,
  ): Effect.fn.Return<{ readonly key: string; readonly gitDir: string }, RepositoryInspectionError> {
    const output = yield* runGit(['rev-parse', '--is-inside-work-tree', '--git-common-dir'], directory)
    const [insideWorkTree, commonDir] = output.split('\n')
    if (insideWorkTree !== 'true' || !commonDir) {
      return yield* Effect.fail(inspectionError('resolveIdentity', 'directory is not a git work tree'))
    }
    const commonPath = resolve(directory, commonDir)
    let key = commonPath
    try {
      key = realpathSync.native(commonPath)
    } catch {
      // Git may resolve the common directory while filesystem canonicalization races.
    }
    return { key, gitDir: directory }
  })

  const getMainBranch = Effect.fn('RepositoryInspection.getMainBranch')(function* (
    directory: string,
  ): Effect.fn.Return<string, RepositoryInspectionError> {
    const refs = yield* runGit(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], directory)
    const available = new Set(refs.split('\n').filter(Boolean))
    const remoteHead = yield* runGit(['symbolic-ref', 'refs/remotes/origin/HEAD'], directory).pipe(
      Effect.catchTag('RepositoryInspectionError', () => Effect.succeed('')),
    )
    if (remoteHead.startsWith('refs/remotes/') && SAFE_REF_PATTERN.test(remoteHead) && available.has(remoteHead)) {
      return remoteHead
    }
    for (const ref of [
      'refs/heads/main',
      'refs/heads/master',
      'refs/remotes/origin/main',
      'refs/remotes/origin/master',
    ]) {
      if (available.has(ref)) return ref
    }
    return yield* Effect.fail(inspectionError('main-reference', 'No local main reference is available'))
  })

  const getCommitFacts = Effect.fn('RepositoryInspection.getCommitFacts')(function* (
    directory: string,
    range: InspectionRange,
    mainBranch: string | null,
  ): Effect.fn.Return<readonly CommitInfo[], RepositoryInspectionError> {
    if (mainBranch !== null && !SAFE_REF_PATTERN.test(mainBranch)) {
      return yield* Effect.fail(inspectionError('main-reference', 'Invalid main reference'))
    }
    const log = yield* runGit(
      [
        'log',
        '--all',
        `--since-as-filter=${range.start.toISOString()}`,
        `--until=${range.end.toISOString()}`,
        '--format=%H|%cI',
      ],
      directory,
    )
    if (!log) return []
    const issues: { operation: string; message: string }[] = []
    const until = `--until=${(range.observedAt ?? range.end).toISOString()}`
    const mainOutput =
      mainBranch === null
        ? null
        : yield* runGit(['log', mainBranch, until, '--format=%H'], directory).pipe(
            Effect.catchTag('RepositoryInspectionError', () => {
              issues.push({ operation: 'main-membership', message: 'Main commit membership could not be inspected.' })
              return Effect.succeed(null)
            }),
          )
    const mainCommits = mainOutput === null ? null : new Set(mainOutput.split('\n').filter(Boolean))
    const revertOutput =
      mainBranch === null
        ? null
        : yield* runGit(['log', mainBranch, until, '--grep=^This reverts commit', '--format=%B%x1e'], directory).pipe(
            Effect.catchTag('RepositoryInspectionError', () => {
              issues.push({ operation: 'revert-history', message: 'Main revert history could not be inspected.' })
              return Effect.succeed(null)
            }),
          )
    const isReverted = revertOutput === null ? null : revertedCommits(revertOutput)
    const facts: CommitInfo[] = []
    for (const line of log.split('\n').filter(Boolean)) {
      const [sha = '', timestamp = ''] = line.split('|')
      const parsedTimestamp = new Date(timestamp)
      if (!/^[0-9a-f]{7,40}$/i.test(sha) || !Number.isFinite(parsedTimestamp.getTime())) {
        return yield* Effect.fail(inspectionError('commit-history', 'Git returned invalid commit evidence'))
      }
      if (
        parsedTimestamp < range.start ||
        parsedTimestamp > range.end ||
        parsedTimestamp > (range.observedAt ?? range.end)
      )
        continue
      facts.push({
        sha,
        timestamp: parsedTimestamp,
        inMain: mainCommits?.has(sha) ?? null,
        wasReverted: isReverted?.(sha) ?? null,
        ...(issues.length > 0 ? { inspectionIssues: issues } : {}),
      })
    }
    return facts
  })

  const getMergedPullRequests = Effect.fn('RepositoryInspection.getMergedPullRequests')(function* (
    directory: string,
    range: InspectionRange,
    mainBranch: string,
    remote: ForgeRemote,
  ): Effect.fn.Return<readonly MergedPullRequest[], RepositoryInspectionError> {
    if (!SAFE_REF_PATTERN.test(mainBranch)) {
      return yield* Effect.fail(inspectionError('main-reference', 'Invalid main reference'))
    }
    const log = yield* runGit(
      [
        'log',
        mainBranch,
        `--since-as-filter=${range.start.toISOString()}`,
        `--until=${(range.observedAt ?? range.end).toISOString()}`,
        '--extended-regexp',
        ...PULL_REQUEST_MESSAGE_PATTERNS.map(pattern => `--grep=${pattern}`),
        '--format=%H%x1f%cI%x1f%B%x1e',
      ],
      directory,
    )
    const isReverted = revertedCommits(log)
    const merges: Omit<MergedPullRequest, 'wasReverted'>[] = []
    const revertedNumbers = new Set<number>()
    for (const record of log.split('\x1e')) {
      const [sha = '', timestamp = '', message = ''] = record.trimStart().split('\x1f')
      const revertedNumber = revertedPullRequestNumber(remote, message)
      if (revertedNumber !== null) revertedNumbers.add(revertedNumber)
      const number = mergedPullRequestNumber(remote, message)
      if (number !== null) merges.push({ number, sha, timestamp: new Date(timestamp) })
    }
    return merges.map(merge => ({
      ...merge,
      wasReverted: revertedNumbers.has(merge.number) || isReverted(merge.sha),
    }))
  })

  return { resolveIdentity, getMainBranch, getCommitFacts, getMergedPullRequests }
}

export const RepositoryInspectionLive: Layer.Layer<RepositoryInspection, never, CommandRunner> = Layer.effect(
  RepositoryInspection,
  Effect.map(CommandRunner, makeLiveInspection),
)
