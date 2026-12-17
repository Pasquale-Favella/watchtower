import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { createBrowserDiagnostics } from '../src/platform/electron/main/preview/browser-diagnostics.js'
import { agentMayOpen, isLoopbackUrl } from '../src/platform/electron/main/preview/browser-url-policy.js'
import { workspaceBrowserToolInputSchemas } from '../src/shared/schemas/workspace-browser.js'

describe('browser diagnostics buffer', () => {
  it('numbers entries and reads only what came after a cursor', () => {
    const logs = createBrowserDiagnostics(10, () => 7)
    logs.record({ kind: 'console', level: 'info', text: 'ready' })
    const mark = logs.read().cursor
    logs.record({ kind: 'request', level: 'error', text: 'GET 500 /api', source: '/api' })
    expect(mark).toBe(1)
    expect(logs.read(mark)).toEqual({
      entries: [{ seq: 2, kind: 'request', level: 'error', text: 'GET 500 /api', source: '/api', timestamp: 7 }],
      cursor: 2,
      omitted: 0,
    })
    expect(logs.read(2)).toEqual({ entries: [], cursor: 2, omitted: 0 })
  })

  it('evicts the oldest entries and counts what a page leaves out', () => {
    const logs = createBrowserDiagnostics(3)
    for (let index = 1; index <= 5; index += 1) logs.record({ kind: 'console', level: 'warning', text: `w${index}` })
    const all = logs.read()
    expect(all.entries.map(entry => entry.seq)).toEqual([3, 4, 5])
    expect(all.omitted).toBe(2)
    const newest = logs.read(0, 1)
    expect(newest.entries.map(entry => entry.text)).toEqual(['w5'])
    expect(newest.omitted).toBe(4)
    expect(logs.read(0, 0)).toMatchObject({ entries: [], cursor: 5, omitted: 5 })
  })

  it('treats a cursor from the future as the latest one and bounds text', () => {
    const logs = createBrowserDiagnostics()
    logs.record({ kind: 'console', level: 'error', text: 'x'.repeat(5000), source: 's'.repeat(5000) })
    expect(logs.read(99)).toEqual({ entries: [], cursor: 1, omitted: 0 })
    const [entry] = logs.read().entries
    expect(entry?.text).toHaveLength(800)
    expect(entry?.source).toHaveLength(500)
  })
})

describe('agent address policy', () => {
  it('treats only loopback hosts as local', () => {
    for (const url of [
      'http://localhost:5173/',
      'http://app.localhost/',
      'http://127.0.0.1:3000/x',
      'http://127.4.5.6/',
      'http://[::1]:8080/',
    ])
      expect(isLoopbackUrl(url)).toBe(true)
    for (const url of ['https://example.com/', 'http://localhost.example.com/', 'http://10.0.0.2/', 'not a url'])
      expect(isLoopbackUrl(url)).toBe(false)
  })

  it('lets an agent open loopback addresses and origins the user opened', () => {
    const trusted = new Set(['https://docs.example.com'])
    expect(agentMayOpen('http://localhost:3000/', new Set())).toBe(true)
    expect(agentMayOpen('https://docs.example.com/guide?q=1', trusted)).toBe(true)
    expect(agentMayOpen('http://docs.example.com/', trusted)).toBe(false)
    expect(agentMayOpen('https://example.com/', trusted)).toBe(false)
  })
})

describe('preview_logs arguments', () => {
  const decode = Schema.decodeUnknownResult(workspaceBrowserToolInputSchemas.preview_logs)
  it('accepts a cursor and a bounded limit', () => {
    expect(decode({ tabId: 'tab', since: 4, limit: 20 })._tag).toBe('Success')
    expect(decode({})._tag).toBe('Success')
  })
  it('rejects negative cursors and oversized limits', () => {
    expect(decode({ since: -1 })._tag).toBe('Failure')
    expect(decode({ limit: 101 })._tag).toBe('Failure')
    expect(decode({ since: 1.5 })._tag).toBe('Failure')
  })
})
