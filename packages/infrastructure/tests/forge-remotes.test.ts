import {
  builtInForgeForHost,
  forgePullRequestUrl,
  mergedPullRequestNumber,
  normalizeForgeHost,
  parseForgePullRequestUrl,
  parseGitRemote,
  recognizeForgeRemote,
  recognizePullRequestUrl,
  revertedPullRequestNumber,
} from '@watchtower/shared/schemas/forges'
import { describe, expect, it } from 'vitest'

import { patchForPath } from '../src/workspace/forges/unified-diff.js'
import { parseRemoteConfig } from '../src/workspace/pull-requests.js'

describe('forge remotes', () => {
  it.each([
    ['git@github.com:owner/repo.git', 'github', 'github.com', 'owner/repo', 'https://github.com/owner/repo'],
    ['https://github.com/owner/repo', 'github', 'github.com', 'owner/repo', 'https://github.com/owner/repo'],
    [
      'ssh://git@gitlab.com/group/sub/project.git',
      'gitlab',
      'gitlab.com',
      'group/sub/project',
      'https://gitlab.com/group/sub/project',
    ],
    [
      'git@altssh.gitlab.com:group/project.git',
      'gitlab',
      'gitlab.com',
      'group/project',
      'https://gitlab.com/group/project',
    ],
    [
      'git@bitbucket.org:workspace/repo.git',
      'bitbucket',
      'bitbucket.org',
      'workspace/repo',
      'https://bitbucket.org/workspace/repo',
    ],
    ['https://codeberg.org/owner/repo.git', 'forgejo', 'codeberg.org', 'owner/repo', 'https://codeberg.org/owner/repo'],
    [
      'git@ssh.dev.azure.com:v3/org/My%20Project/repo',
      'azure-devops',
      'dev.azure.com',
      'org/My%20Project/_git/repo',
      'https://dev.azure.com/org/My%2520Project/_git/repo',
    ],
    [
      'https://org@dev.azure.com/org/project/_git/repo',
      'azure-devops',
      'dev.azure.com',
      'org/project/_git/repo',
      'https://dev.azure.com/org/project/_git/repo',
    ],
    [
      'https://org.visualstudio.com/DefaultCollection/project/_git/repo',
      'azure-devops',
      'dev.azure.com',
      'org/project/_git/repo',
      'https://dev.azure.com/org/project/_git/repo',
    ],
  ])('recognizes %s', (remote, kind, host, repository, webUrl) => {
    expect(recognizeForgeRemote(remote)).toEqual({ kind, host, repository, webUrl })
  })

  it('routes a self-hosted host through the forge configured in Settings, overriding built-in recognition', () => {
    expect(recognizeForgeRemote('git@git.corp.example:team/app.git')).toBeNull()
    expect(recognizeForgeRemote('git@git.corp.example:team/app.git', { 'git.corp.example': 'github' })).toMatchObject({
      kind: 'github',
      host: 'git.corp.example',
      repository: 'team/app',
    })
    expect(recognizeForgeRemote('https://gitlab.corp.example/a/b', { 'gitlab.corp.example': 'forgejo' })?.kind).toBe(
      'forgejo',
    )
  })

  it('keeps a web port of an HTTP remote and drops an SSH port', () => {
    expect(parseGitRemote('https://git.example:8443/o/r.git')?.host).toBe('git.example:8443')
    expect(parseGitRemote('ssh://git@git.example:2222/o/r.git')?.host).toBe('git.example')
  })

  it('rejects remotes that are local paths, traversal or not a repository', () => {
    expect(parseGitRemote('C:/repos/app')).toBeNull()
    expect(parseGitRemote('../other')).toBeNull()
    // The URL parser resolves the dot segment, which leaves no owner.
    expect(recognizeForgeRemote('https://github.com/owner/../repo')).toBeNull()
    expect(recognizeForgeRemote('https://github.com/owner')).toBeNull()
    expect(recognizeForgeRemote('https://github.com/a/b/c')).toBeNull()
  })

  it('normalizes hosts and recognizes built-in hosts by name', () => {
    expect(normalizeForgeHost(' HTTPS://Git.Example.com/path ')).toBe('git.example.com')
    expect(normalizeForgeHost('not a host')).toBeNull()
    expect(builtInForgeForHost('tenant.ghe.com')).toBe('github')
    expect(builtInForgeForHost('gitea.example.org')).toBe('forgejo')
    expect(builtInForgeForHost('example.org')).toBeNull()
  })

  it('builds and parses pull request URLs per forge, only on the same repository', () => {
    const gitlab = recognizeForgeRemote('https://gitlab.com/group/sub/project')
    if (!gitlab) throw new Error('unrecognized')
    expect(forgePullRequestUrl(gitlab, 4)).toBe('https://gitlab.com/group/sub/project/-/merge_requests/4')
    expect(parseForgePullRequestUrl(gitlab, 'https://gitlab.com/group/sub/project/-/merge_requests/4/diffs')).toBe(4)
    expect(parseForgePullRequestUrl(gitlab, 'https://gitlab.com/group/other/-/merge_requests/4')).toBeNull()
    const github = { kind: 'github' as const, webUrl: 'https://github.com/owner/repo' }
    expect(parseForgePullRequestUrl(github, 'https://github.com/OWNER/repo/pull/7')).toBe(7)
    expect(parseForgePullRequestUrl(github, 'https://evil.example/owner/repo/pull/7')).toBeNull()
  })
})

describe('pull request URLs without a checkout', () => {
  it.each([
    ['https://github.com/owner/repo/pull/7/files', 'github', 'owner/repo', 7],
    ['https://gitlab.com/group/sub/app/-/merge_requests/4', 'gitlab', 'group/sub/app', 4],
    ['https://bitbucket.org/ws/repo/pull-requests/5', 'bitbucket', 'ws/repo', 5],
    ['https://codeberg.org/owner/repo/pulls/6', 'forgejo', 'owner/repo', 6],
    ['https://dev.azure.com/org/project/_git/repo/pullrequest/8', 'azure-devops', 'org/project/_git/repo', 8],
  ])('recognizes %s', (url, kind, repository, number) => {
    expect(recognizePullRequestUrl(url)).toMatchObject({ remote: { kind, repository }, number })
  })

  it('accepts a host that only looks like a forge once the user configured it', () => {
    const url = 'https://gitlab.attacker.example/group/app/-/merge_requests/4'
    expect(recognizePullRequestUrl(url)).toBeNull()
    expect(recognizePullRequestUrl(url, { 'gitlab.attacker.example': 'gitlab' })?.number).toBe(4)
  })

  it('rejects a path that is not valid percent encoding', () => {
    expect(recognizePullRequestUrl('https://dev.azure.com/org/100%/_git/repo/pullrequest/8')).toBeNull()
    const azure = { kind: 'azure-devops' as const, webUrl: 'https://dev.azure.com/org/project/_git/repo' }
    expect(parseForgePullRequestUrl(azure, 'https://dev.azure.com/org/100%/_git/repo/pullrequest/8')).toBeNull()
  })

  it('rejects plain HTTP and URLs that name no pull request', () => {
    expect(recognizePullRequestUrl('http://github.com/owner/repo/pull/7')).toBeNull()
    expect(recognizePullRequestUrl('https://github.com/owner/repo')).toBeNull()
  })
})

describe('pull requests named by main commits', () => {
  const remotes = {
    github: { kind: 'github', repository: 'owner/repo' },
    gitlab: { kind: 'gitlab', repository: 'group/app' },
    bitbucket: { kind: 'bitbucket', repository: 'ws/repo' },
    azure: { kind: 'azure-devops', repository: 'org/project/_git/repo' },
    forgejo: { kind: 'forgejo', repository: 'owner/repo' },
  } as const

  it.each([
    ['github', 'feat: add export (#12)\n\n* wip', 12],
    ['github', 'Merge pull request #12 from owner/feature\n\nfeat: add export', 12],
    ['github', 'fix: follow up on (#12) again', null],
    ['github', 'feat: add export\n\nCloses (#12)', null],
    ['gitlab', "Merge branch 'feature' into 'main'\n\nAdd export\n\nSee merge request group/app!12", 12],
    ['gitlab', "Merge branch 'feature' into 'main'\n\nSee merge request group/other!12", null],
    ['bitbucket', 'Merged in feature (pull request #12)\n\nAdd export', 12],
    ['azure', 'Merged PR 12: Add export', 12],
    ['forgejo', "Merge pull request 'Add export' (#12) from feature into main", 12],
  ] as const)('reads a %s merge from %j', (forge, message, number) => {
    expect(mergedPullRequestNumber(remotes[forge], message)).toBe(number)
  })

  it.each([
    ['github', 'Revert "feat: add export" (#15)\n\nReverts owner/repo#12', 12],
    ['github', 'Revert "feat: add export (#12)" (#15)', 12],
    ['github', 'Revert "Revert "feat: add export (#12)" (#15)" (#20)', 15],
    ['gitlab', 'Revert "Merge branch"\n\nThis reverts merge request !12', 12],
    ['github', 'feat: add export (#12)', null],
  ] as const)('reads a %s revert from %j', (forge, message, number) => {
    expect(revertedPullRequestNumber(remotes[forge], message)).toBe(number)
  })
})

describe('checkout remotes and patches', () => {
  it('lists origin first', () => {
    expect(
      parseRemoteConfig('remote.upstream.url git@github.com:a/b.git\nremote.origin.url https://gitlab.com/c/d\n'),
    ).toEqual([
      { name: 'origin', url: 'https://gitlab.com/c/d' },
      { name: 'upstream', url: 'git@github.com:a/b.git' },
    ])
  })

  it('cuts one file out of a multi-file diff, by new or old path', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git a/old.ts b/new.ts',
      'rename from old.ts',
      'rename to new.ts',
      '',
    ].join('\n')
    expect(patchForPath(diff, 'a.ts')).toContain('+new')
    expect(patchForPath(diff, 'new.ts')).toContain('rename to new.ts')
    expect(patchForPath(diff, 'old.ts')).toContain('rename from old.ts')
    expect(patchForPath(diff, 'missing.ts')).toBeNull()
  })
})
