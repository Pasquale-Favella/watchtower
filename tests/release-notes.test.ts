import { describe, expect, it } from 'vitest'

import {
  extractReleaseInfo,
  MAX_RELEASE_NOTES_LENGTH,
  normalizeReleaseDate,
  sanitizeReleaseName,
  sanitizeReleaseNotes,
} from '../src/platform/electron/main/release-notes.js'

describe('release notes sanitizer', () => {
  it('turns the GitHub HTML body into markdown-ish text', () => {
    const html =
      '<h2>What&apos;s new</h2><ul><li>Faster <strong>scans</strong></li><li>Fix &amp; polish &lt;3</li></ul>' +
      '<p>See <a href="https://github.com/o/r/pull/1">the PR</a> for <code>details</code>.</p>'
    expect(sanitizeReleaseNotes(html)).toBe(
      [
        "## What's new",
        '',
        '- Faster **scans**',
        '- Fix & polish <3',
        '',
        'See [the PR](https://github.com/o/r/pull/1) for \x60details\x60.',
      ].join('\n'),
    )
  })

  it('strips scripts, styles, event handlers, comments, images and unknown tags', () => {
    const html =
      '<p onclick="steal()">Hello</p><script>alert(1)</script><style>body{x:y}</style><!-- note -->' +
      '<img src="https://evil.example/x.png" onerror="x()"><iframe src="https://evil.example"></iframe>' +
      '<custom-tag data-x="1">kept text</custom-tag><svg><text>no</text></svg>'
    const text = sanitizeReleaseNotes(html) ?? ''
    expect(text).toBe('Hello\n\nkept text')
    expect(text).not.toMatch(/[<>]|onclick|onerror|alert|evil/)
  })

  it('swallows an unclosed script and an unterminated tag', () => {
    expect(sanitizeReleaseNotes('Safe<script>alert(1)')).toBe('Safe')
    expect(sanitizeReleaseNotes('Safe <img src=x onerror=alert(1)')).toBe('Safe')
  })

  it('drops links and images with non-web schemes from html and markdown', () => {
    const text = sanitizeReleaseNotes(
      '<a href="javascript:alert(1)">click</a> [md](javascript:alert(1)) ![pixel](https://evil.example/p.png) [ok](https://example.com/a)',
    )
    expect(text).toBe('click md pixel [ok](https://example.com/a)')
  })

  it('does not decode entities into markup that survives', () => {
    expect(sanitizeReleaseNotes('Safe &lt;script&gt;alert(1)&lt;/script&gt;')).toBe('Safe')
    expect(sanitizeReleaseNotes('One &#X3C;img src=x onerror=y&#x3e; two')).toBe('One  two')
    expect(sanitizeReleaseNotes('<pre><code>&lt;img src=x&gt;safe</code></pre>')).toBe('```\nsafe\n```')
    expect(sanitizeReleaseNotes('a&#0;b &#xD800; &#x1F600;')).toBe('a&#0;b &#xD800; \u{1F600}')
  })

  it('removes inline, full-reference, collapsed and shortcut image syntax while preserving alt text', () => {
    expect(
      sanitizeReleaseNotes(
        '![inline](https://example.com/a(b).png) ![full][ref] ![collapsed][] ![shortcut] ![nested [alt]][ref]\n\n' +
          '[ref]: https://example.com/image.png\n[collapsed]: https://example.com/image.png\n' +
          '[shortcut]: https://example.com/image.png',
      ),
    ).toMatch(/^inline full collapsed shortcut nested \[alt\]\n/)
  })

  it('keeps plain markdown and fences code blocks', () => {
    expect(sanitizeReleaseNotes('## Fixes\n\n- one\n- two')).toBe('## Fixes\n\n- one\n- two')
    expect(sanitizeReleaseNotes('<pre><code>a &lt; b</code></pre>')).toBe('\x60\x60\x60\na < b\n\x60\x60\x60')
  })

  it('merges the array form, one heading per version', () => {
    expect(
      sanitizeReleaseNotes([
        { version: '1.2.0', note: '<p>Newest</p>' },
        { version: '1.1.0', note: null },
        { version: '1.0.0', note: 'Oldest' },
        { nope: true },
        'junk',
      ]),
    ).toBe('## 1.2.0\n\nNewest\n\n## 1.0.0\n\nOldest')
  })

  it('returns null for null, empty and unsupported inputs', () => {
    for (const value of [null, undefined, '', '   ', '<p></p>', 42, {}, []])
      expect(sanitizeReleaseNotes(value)).toBeNull()
  })

  it('caps the length', () => {
    const text = sanitizeReleaseNotes('<p>' + 'x'.repeat(MAX_RELEASE_NOTES_LENGTH * 5) + '</p>') ?? ''
    expect(text.length).toBeLessThanOrEqual(MAX_RELEASE_NOTES_LENGTH)
    expect(text.endsWith('…')).toBe(true)
  })

  it('sanitizes names and normalizes dates', () => {
    expect(sanitizeReleaseName('<b>Watchtower</b> 0.3.0 &amp; more')).toBe('Watchtower 0.3.0 & more')
    expect(sanitizeReleaseName(null)).toBeNull()
    expect(sanitizeReleaseName('  ')).toBeNull()
    expect(sanitizeReleaseName('Release &lt;img src=x&gt;')).toBe('Release')
    expect(sanitizeReleaseNotes([{ version: '1.2.0 &lt;img src=x&gt;', note: 'Newest' }])).toBe('## 1.2.0\n\nNewest')
    expect(normalizeReleaseDate('2026-11-20T10:00:00.000Z')).toBe('2026-11-20T10:00:00.000Z')
    expect(normalizeReleaseDate('not a date')).toBeNull()
    expect(normalizeReleaseDate(undefined)).toBeNull()
  })

  it('extracts all release fields from an UpdateInfo', () => {
    expect(
      extractReleaseInfo({
        releaseName: 'v0.3.0',
        releaseNotes: '<li>One</li>',
        releaseDate: '2026-11-20T10:00:00.000Z',
      }),
    ).toEqual({ releaseName: 'v0.3.0', releaseNotes: '- One', releaseDate: '2026-11-20T10:00:00.000Z' })
    expect(extractReleaseInfo({})).toEqual({ releaseName: null, releaseNotes: null, releaseDate: null })
  })
})
