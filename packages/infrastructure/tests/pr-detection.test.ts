import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { queryPullRequestsView } from '@watchtower/core/application/queries/pull-requests-query'
import type { JournalEntry } from '@watchtower/core/domain/observations/types'
import {
  extractPrUrlsFromProviderCall,
  extractPrUrlsFromText,
} from '@watchtower/core/ingestion/normalization/parser-calculations'
import { LedgerIngest } from '@watchtower/core/ports/repository'
import type { PortInput } from '@watchtower/shared/schemas/port'
import { providerSectionSchema } from '@watchtower/shared/schemas/session-cache'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import {
  cachedTurnToClassified,
  collectPrUrlsFromEntry,
  collectSessionMeta,
  compactEntry,
  emptySessionMeta,
  groupIntoTurns,
} from '../src/ingestion/parser.js'
import type { CachedFile } from '../src/ingestion/session-cache.js'
import { sectionNeedsPrEvidenceReparse } from '../src/ingestion/session-cache.js'
import { shortenPrUrl } from '../src/ingestion/sessions-report.js'
import { captureScanPricing } from '../src/pricing/models.js'
import { codex } from '../src/provider-adapters/codex.js'
import { buildAssistantCallResult } from '../src/provider-adapters/session-message.js'
import type { EngineRuntime } from '../src/runtime/engine-runtime.js'
import { buildFixtureCachedCall, buildFixtureCachedFile, buildFixtureCachedTurn } from './fixtures/cached-file.js'
import { atTime, openLedgerFixture, viewInputs } from './fixtures/ledger-runtime.js'
import { providerParserIterator } from './fixtures/provider-effects.js'

const GH = 'https://github.com/acme/repo/pull/12'
const GHE = 'https://ghe.corp.example.com/acme/widget/pull/34'
const GITLAB = 'https://gitlab.com/group/sub/repo/-/merge_requests/56'
const BITBUCKET = 'https://bitbucket.org/acme/repo/pull-requests/78'
const AZURE = 'https://dev.azure.com/acme/My%20Project/_git/repo/pullrequest/90'

describe('extractPrUrlsFromText (provider-neutral shapes)', () => {
  it('keeps matching classic github.com pull URLs', () => {
    expect(extractPrUrlsFromText(`working on ${GH} today`)).toEqual([GH])
  })

  it('matches http and enterprise hosts', () => {
    expect(extractPrUrlsFromText('see http://github.com/acme/repo/pull/12')).toEqual([
      'http://github.com/acme/repo/pull/12',
    ])
    expect(extractPrUrlsFromText(`fixing ${GHE}`)).toEqual([GHE])
  })

  it('matches GitLab merge requests incl. nested groups', () => {
    expect(extractPrUrlsFromText(`review ${GITLAB} please`)).toEqual([GITLAB])
  })

  it('matches Bitbucket pull-requests URLs', () => {
    expect(extractPrUrlsFromText(`see ${BITBUCKET}`)).toEqual([BITBUCKET])
  })

  it.each([
    ['the page address', `${AZURE}?_a=files`],
    ['a Markdown link', `[PR 90](${AZURE}).`],
    ['JSON output', JSON.stringify({ url: AZURE, status: 'active' })],
    ['a clone address with a token', 'https://acme:secret@dev.azure.com/acme/My%20Project/_git/repo/pullrequest/90'],
    ['the older host', 'https://acme.visualstudio.com/My%20Project/_git/repo/pullrequest/90'],
    ['an organization in capitals', 'https://dev.azure.com/ACME/My%20Project/_git/repo/pullrequest/90'],
    ['the older collection', 'https://acme.visualstudio.com/DefaultCollection/My%20Project/_git/repo/pullrequest/90'],
  ])('reads one Azure DevOps address from %s', (_, text) => {
    expect(extractPrUrlsFromText(text)).toEqual([AZURE])
  })

  it('names the project that an Azure DevOps address leaves out', () => {
    expect(extractPrUrlsFromText('https://dev.azure.com/acme/repo/_git/repo/pullrequest/9')).toEqual(
      extractPrUrlsFromText('https://dev.azure.com/acme/_git/repo/pullrequest/9'),
    )
  })

  it('matches Azure DevOps Server on its own host, without credentials', () => {
    expect(
      extractPrUrlsFromText('see https://me:secret@tfs.corp.example/tfs/Main/app/_git/repo/pullrequest/5'),
    ).toEqual(['https://tfs.corp.example/tfs/Main/app/_git/repo/pullrequest/5'])
  })

  it('never keeps a password with an unescaped slash', () => {
    expect(extractPrUrlsFromText('https://me:se/cret@tfs.corp.example/Main/app/_git/repo/pullrequest/5')).toEqual([])
  })

  it('keeps an Azure DevOps address that cannot be decoded', () => {
    const url = 'https://dev.azure.com/acme/100%/_git/repo/pullrequest/5'
    expect(extractPrUrlsFromText(url)).toEqual([url])
    expect(shortenPrUrl(url)).toBe('100%/repo#5')
  })

  it('strips trailing prose punctuation', () => {
    expect(extractPrUrlsFromText(`(${GH}).`)).toEqual([GH])
    expect(extractPrUrlsFromText(`see ${GH}, then deploy`)).toEqual([GH])
  })

  it('dedupes and sorts', () => {
    expect(extractPrUrlsFromText(`${GHE} and ${GH} and ${GHE}`)).toEqual([GHE, GH])
  })

  it('ignores bare issue numbers and non-PR URLs', () => {
    expect(extractPrUrlsFromText('fixes #123')).toEqual([])
    expect(extractPrUrlsFromText('https://github.com/acme/repo/issues/12')).toEqual([])
    expect(extractPrUrlsFromText('https://dev.azure.com/acme/app/_git/repo')).toEqual([])
    expect(extractPrUrlsFromText('https://dev.azure.com/acme/app/_git/repo/pullrequestcreate')).toEqual([])
    expect(extractPrUrlsFromText('')).toEqual([])
  })
})

describe('extractPrUrlsFromProviderCall', () => {
  it('unions user message, bash commands and tool commands', () => {
    expect(
      extractPrUrlsFromProviderCall({
        userMessage: 'keep going',
        bashCommands: [`gh pr view ${GH} --comments`],
        toolSequence: [[{ command: `gh pr create --title x --body ${GHE}` }]],
      }),
    ).toEqual([GHE, GH])
  })

  it('scans provider-persisted assistant text', () => {
    expect(
      extractPrUrlsFromProviderCall({
        userMessage: 'ship it',
        assistantText: `Done, opened ${GITLAB} for review`,
      }),
    ).toEqual([GITLAB])
  })

  it('returns [] when nothing references a PR', () => {
    expect(extractPrUrlsFromProviderCall({ userMessage: 'refactor auth' })).toEqual([])
  })
})

describe('shortenPrUrl', () => {
  it('keeps the github.com owner/repo#n label', () => {
    expect(shortenPrUrl(GH)).toBe('acme/repo#12')
  })

  it('labels enterprise hosts by owner/repo', () => {
    expect(shortenPrUrl(GHE)).toBe('acme/widget#34')
  })

  it('labels nested GitLab groups by the last two segments', () => {
    expect(shortenPrUrl(GITLAB)).toBe('sub/repo#56')
  })

  it('labels Bitbucket pull-requests URLs', () => {
    expect(shortenPrUrl(BITBUCKET)).toBe('acme/repo#78')
  })

  it('labels Azure DevOps URLs by project and repository', () => {
    expect(shortenPrUrl(AZURE)).toBe('My Project/repo#90')
  })

  it('falls back to the raw URL', () => {
    expect(shortenPrUrl('not-a-url')).toBe('not-a-url')
  })
})

function assistantEntry(text: string): JournalEntry {
  return {
    type: 'assistant',
    timestamp: '2026-07-20T10:00:00.000Z',
    sessionId: 'sess-1',
    message: {
      model: 'claude-opus-4-6',
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  }
}

function toolResultEntry(toolOutput: string): JournalEntry {
  return {
    type: 'user',
    timestamp: '2026-07-20T10:01:00.000Z',
    sessionId: 'sess-1',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: toolOutput }],
    },
    toolUseResult: { stdout: toolOutput },
  } as unknown as JournalEntry
}

describe('Claude assistant / tool-result PR capture', () => {
  it('collectPrUrlsFromEntry sees assistant text', () => {
    expect(collectPrUrlsFromEntry(assistantEntry(`Opened ${GH} for review.`))).toEqual([GH])
  })

  it('collectPrUrlsFromEntry sees gh output in tool results', () => {
    expect(collectPrUrlsFromEntry(toolResultEntry(`${GHE}\nCreated pull request.`))).toEqual([GHE])
  })

  it('collectSessionMeta unions text-level links with pr-link entries', () => {
    const meta = emptySessionMeta()
    collectSessionMeta(assistantEntry(`Working on ${GH}`), meta)
    collectSessionMeta({ type: 'pr-link', prUrl: GHE } as unknown as JournalEntry, meta)
    expect(meta.prLinks).toEqual([GH, GHE])
  })

  it('gives a pr-link entry the same address as the text', () => {
    const meta = emptySessionMeta()
    collectSessionMeta(assistantEntry(`Opened ${AZURE}`), meta)
    collectSessionMeta(
      {
        type: 'pr-link',
        prUrl: 'https://acme.visualstudio.com/My%20Project/_git/repo/pullrequest/90',
      } as unknown as JournalEntry,
      meta,
    )
    expect(meta.prLinks).toEqual([AZURE])
  })

  it('groupIntoTurns attributes assistant and tool-result URLs to the turn', () => {
    const userEntry: JournalEntry = {
      type: 'user',
      timestamp: '2026-07-20T09:59:00.000Z',
      sessionId: 'sess-1',
      message: { role: 'user', content: [{ type: 'text', text: 'implement the widget' }] },
    }
    const entries = [userEntry, assistantEntry(`Done, see ${GH}`), toolResultEntry(GHE)].map(raw => compactEntry(raw))
    const turns = groupIntoTurns(entries, new Set(), undefined, captureScanPricing())
    expect(turns).toHaveLength(1)
    expect(turns[0]!.prRefs).toEqual([GHE, GH])
  })
})

describe('cachedTurnToClassified fallback (pre-capture cache entries)', () => {
  it('re-extracts enterprise URLs from the stored user message', () => {
    const turn = buildFixtureCachedTurn(0, `please review ${GHE} today`)
    const classified = cachedTurnToClassified(turn, undefined, captureScanPricing())
    expect(classified.prRefs).toEqual([GHE])
  })

  it('re-extracts PR URLs from executed bash commands', () => {
    const call = { ...buildFixtureCachedCall(0), bashCommands: [`gh pr view ${GH} --json url`] }
    const turn = buildFixtureCachedTurn(0, 'check the pipeline', { calls: [call] })
    const classified = cachedTurnToClassified(turn, undefined, captureScanPricing())
    expect(classified.prRefs).toEqual([GH])
  })
})

describe('end-to-end: pre-capture shaped sessions reach the PR section', () => {
  function ledgerWithTurns(turns: CachedFile['turns'], prLinks?: string[]): EngineRuntime {
    const { runtime } = openLedgerFixture()
    const file = buildFixtureCachedFile({ turns, ...(prLinks ? { prLinks } : {}) })
    runtime.runSync(
      Effect.flatMap(LedgerIngest, ingest =>
        ingest.portIn({
          provider: 'opencode',
          envFingerprint: 'env-demo',
          filePath: '/cache/opencode/sess-9.jsonl',
          verdict: 'new',
          cachedFile: file,
        } satisfies PortInput),
      ),
    )
    return runtime
  }

  it('a session whose only evidence is a GHE link in the prompt appears', () => {
    const runtime = ledgerWithTurns([buildFixtureCachedTurn(0, `continue work on ${GHE}`)])
    const payload = runtime.runSync(
      atTime(queryPullRequestsView(viewInputs({ period: 'lifetime' })), new Date(2026, 7, 6)),
    )
    expect(payload.rows.map(r => r.url)).toEqual([GHE])
    expect(payload.rows[0]!.label).toBe('acme/widget#34')
  })

  it('a session whose only evidence is an Azure DevOps link gets a cost', () => {
    const runtime = ledgerWithTurns([buildFixtureCachedTurn(0, `continue work on ${AZURE}`)])
    const payload = runtime.runSync(
      atTime(queryPullRequestsView(viewInputs({ period: 'lifetime' })), new Date(2026, 7, 6)),
    )
    expect(payload.rows.map(r => r.url)).toEqual([AZURE])
    expect(payload.rows[0]!.cost).toBeGreaterThan(0)
  })

  it('a session whose only evidence is a gh command in the turn appears', () => {
    const call = { ...buildFixtureCachedCall(0), bashCommands: [`gh pr view ${GH} --comments`] }
    const runtime = ledgerWithTurns([buildFixtureCachedTurn(0, 'look at the failing check', { calls: [call] })])
    const payload = runtime.runSync(
      atTime(queryPullRequestsView(viewInputs({ period: 'lifetime' })), new Date(2026, 7, 6)),
    )
    expect(payload.rows.map(r => r.url)).toEqual([GH])
  })
})

describe('shared assistant-call seam (opencode / kilo-code)', () => {
  it('keeps assistant text as PR evidence', () => {
    const call = Result.getOrThrow(
      buildAssistantCallResult({
        providerName: 'opencode',
        dedupKey: 'opencode:sess-1:msg-1',
        sessionId: 'sess-1',
        data: { role: 'assistant', modelID: 'demo-model', tokens: { input: 10, output: 5 } },
        parts: [{ type: 'text', text: `Opened ${GH} for review` }],
        timeCreatedMs: Date.parse('2026-07-20T10:00:00.000Z'),
        userMessage: 'ship it',
      }),
    )
    expect(extractPrUrlsFromProviderCall(call!)).toEqual([GH])
    expect(call).toHaveProperty('assistantText')
  })

  it('keeps tool inputs as PR evidence', () => {
    const call = Result.getOrThrow(
      buildAssistantCallResult({
        providerName: 'opencode',
        dedupKey: 'opencode:sess-1:msg-2',
        sessionId: 'sess-1',
        data: { role: 'assistant', modelID: 'demo-model', tokens: { input: 10, output: 5 } },
        parts: [{ type: 'tool', tool: 'bash', state: { input: { command: `gh pr view ${GHE}` } } }],
        timeCreatedMs: Date.parse('2026-07-20T10:00:00.000Z'),
        userMessage: 'check ci',
      }),
    )
    expect(extractPrUrlsFromProviderCall(call!)).toEqual([GHE])
    expect(call).toHaveProperty('assistantText')
  })

  it('omits assistantText when there is no text', () => {
    const call = Result.getOrThrow(
      buildAssistantCallResult({
        providerName: 'opencode',
        dedupKey: 'opencode:sess-1:msg-3',
        sessionId: 'sess-1',
        data: { role: 'assistant', modelID: 'demo-model', tokens: { input: 10, output: 5 } },
        parts: [{ type: 'tool', tool: 'read', state: { input: {} } }],
        timeCreatedMs: Date.parse('2026-07-20T10:00:00.000Z'),
        userMessage: 'read the file',
      }),
    )
    expect(call).not.toHaveProperty('assistantText')
    expect(extractPrUrlsFromProviderCall(call!)).toEqual([])
  })
})

describe('codex assistant text reaches the PR seam', () => {
  it('emits assistantText naming the PR the agent printed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tr-codex-pr-'))
    process.env['WATCHTOWER_CACHE_DIR'] = mkdtempSync(join(tmpdir(), 'tr-codex-cache-'))
    const filePath = join(dir, 'rollout-2026-07-20.jsonl')
    const lines = [
      {
        type: 'session_meta',
        timestamp: '2026-07-20T10:00:00.000Z',
        payload: { session_id: 'sess-x', cwd: '/work/demo', model: 'gpt-5' },
      },
      {
        type: 'response_item',
        timestamp: '2026-07-20T10:00:01.000Z',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ship the widget' }] },
      },
      {
        type: 'response_item',
        timestamp: '2026-07-20T10:00:02.000Z',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Done, opened ${GH}` }] },
      },
      {
        type: 'event_msg',
        timestamp: '2026-07-20T10:00:03.000Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              total_tokens: 100,
              input_tokens: 60,
              cached_input_tokens: 0,
              output_tokens: 30,
              reasoning_output_tokens: 10,
            },
            last_token_usage: {
              input_tokens: 60,
              cached_input_tokens: 0,
              output_tokens: 30,
              reasoning_output_tokens: 10,
            },
          },
        },
      },
    ]
    writeFileSync(filePath, lines.map(l => JSON.stringify(l)).join('\n'))
    const parser = codex.createSessionParser({ path: filePath, project: 'demo', provider: 'codex' }, new Set())
    const calls = []
    for await (const call of providerParserIterator(parser)) calls.push(call)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toHaveProperty('assistantText')
    expect(extractPrUrlsFromProviderCall(calls[0]!)).toEqual([GH])
  })
})

describe('one-shot PR-evidence re-parse marker', () => {
  it('fires for sections written before the current capture', () => {
    expect(sectionNeedsPrEvidenceReparse({})).toBe(true)
    expect(sectionNeedsPrEvidenceReparse({ prEvidenceV2: false })).toBe(true)
    expect(sectionNeedsPrEvidenceReparse({ prEvidenceV2: true })).toBe(false)
  })

  it('the section schema accepts old sections and stamped ones', () => {
    expect(Schema.decodeUnknownResult(providerSectionSchema)({ envFingerprint: 'x', files: {} })._tag).toBe('Success')
    const stamped = Schema.decodeUnknownSync(providerSectionSchema)({
      envFingerprint: 'x',
      files: {},
      prEvidenceV2: true,
    })
    expect(stamped.prEvidenceV2).toBe(true)
  })
})
