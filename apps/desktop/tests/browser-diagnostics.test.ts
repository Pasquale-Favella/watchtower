import { workspaceBrowserToolInputSchemas } from '@watchtower/shared/schemas/workspace-browser'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { createBrowserDiagnostics } from '../src/platform/electron/main/preview/browser-diagnostics.js'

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
