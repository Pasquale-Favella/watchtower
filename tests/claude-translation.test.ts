import {
  boundedText,
  encodeToolInput,
  toolMetadata,
  toolOutputDetails,
} from '../src/infrastructure/agent-harnesses/drivers/claude/translation.js'
import { describe, expect, it } from './support/effect.js'

describe('Claude tool translation', () => {
  it('classifies SDK tools and keeps their command and paths', () => {
    expect(toolMetadata('Bash', { command: 'npm test', cwd: '/repo' })).toMatchObject({
      category: 'command',
      command: 'npm test',
      cwd: '/repo',
    })
    expect(toolMetadata('Read', { file_path: '/repo/a.ts' })).toMatchObject({ category: 'fileRead' })
    expect(toolMetadata('WebFetch', { url: 'https://example.invalid' })).toMatchObject({ category: 'web' })
  })

  it('reads the exit code and duration from a tool result', () => {
    expect(toolOutputDetails({ exit_code: 2, duration_ms: 40 }).metadata).toMatchObject({ exitCode: 2, durationMs: 40 })
    expect(toolOutputDetails('plain text')).toEqual({ metadata: {} })
  })

  it('bounds tool text by UTF-8 size and marks the cut', () => {
    expect(boundedText('short', 64)).toBe('short')
    const cut = boundedText('é'.repeat(400), 128)
    expect(cut.endsWith('… [truncated]')).toBe(true)
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(128)
  })

  it('encodes tool input as bounded JSON and skips what cannot be encoded', () => {
    expect(encodeToolInput({ a: 1 })).toBe('{"a":1}')
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(encodeToolInput(cyclic)).toBeUndefined()
  })
})
