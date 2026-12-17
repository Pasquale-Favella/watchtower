import { describe, expect, it } from 'vitest'

import {
  compactBrowserSnapshot,
  MAX_BROWSER_SNAPSHOT_BYTES,
} from '../src/platform/electron/main/preview/browser-snapshot.js'

const source = {
  url: 'https://example.test/',
  title: 'Example',
  loading: false,
  visibleText: 'Page text',
  viewport: { width: 800, height: 600 },
  interactiveElements: [{ ref: 'g1e1', tag: 'button', role: 'button', name: 'Save', selector: '#save', x: 10, y: 20 }],
  accessibilityTree: 'button "Save"',
  dialog: null,
}

describe('compact browser snapshots', () => {
  it('reports the screenshot size and the latest logs with diagnostics', () => {
    const result = compactBrowserSnapshot(source, {
      includeDiagnostics: true,
      screenshot: { width: 390, height: 844 },
      logs: {
        cursor: 12,
        omitted: 0,
        entries: Array.from({ length: 12 }, (_, index) => ({
          seq: index + 1,
          kind: 'console' as const,
          level: 'info' as const,
          text: `line ${index + 1}`,
          timestamp: index,
        })),
      },
    })
    expect(result.screenshot).toEqual({ width: 390, height: 844 })
    expect(result.logs).toMatchObject({ cursor: 12 })
    expect((result.logs as { entries: { seq: number }[] }).entries.map(entry => entry.seq)).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12,
    ])
  })

  it('sends one ref representation and excludes optional diagnostics and internal geometry by default', () => {
    const result = compactBrowserSnapshot(source)
    expect(result.interactiveElements).toEqual([{ ref: 'g1e1', tag: 'button', role: 'button', name: 'Save' }])
    expect(result).not.toHaveProperty('accessibilityTree')
    expect(result).not.toHaveProperty('logs')
    expect(result).not.toHaveProperty('screenshot')
  })

  it('keeps pending dialogs available without diagnostic opt-in', () => {
    const result = compactBrowserSnapshot({ ...source, dialog: { type: 'confirm', message: 'Continue?' } })
    expect(result.dialog).toEqual({ type: 'confirm', message: 'Continue?' })
  })

  it('bounds UTF-8 JSON bytes while retaining usable refs and valid Unicode', () => {
    const result = compactBrowserSnapshot(
      {
        ...source,
        visibleText: '😀'.repeat(16000),
        interactiveElements: Array.from({ length: 60 }, (_, index) => ({
          ref: `g1e${index}`,
          role: 'button',
          name: '😀'.repeat(120),
        })),
        accessibilityTree: '界'.repeat(20000),
      },
      {
        includeDiagnostics: true,
        screenshotPath: 'C:/artifacts/screenshot.png',
        logs: {
          cursor: 24,
          omitted: 0,
          entries: Array.from({ length: 24 }, (_, index) => ({
            seq: index + 1,
            kind: 'console' as const,
            level: 'error' as const,
            text: '界'.repeat(800),
            timestamp: index,
          })),
        },
      },
    )
    const json = JSON.stringify(result)
    expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(MAX_BROWSER_SNAPSHOT_BYTES)
    expect(json).not.toMatch(/\\u[dD][89aAbB][0-9a-fA-F]{2}/)
    expect(result).toMatchObject({ truncated: true, screenshotPath: 'C:/artifacts/screenshot.png' })
    expect(result.interactiveElements).not.toHaveLength(0)
  })
})
