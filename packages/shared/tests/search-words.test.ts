import { describe, expect, it } from 'vitest'

import { scoreSearchWords } from '../src/search-ranking.js'

const rank = (names: readonly string[], query: string) =>
  names
    .map(name => ({ name, score: scoreSearchWords([name], query) }))
    .filter((entry): entry is { name: string; score: number } => entry.score !== null)
    .sort((left, right) => left.score - right.score)
    .map(entry => entry.name)

describe('scoreSearchWords', () => {
  it('needs every word, in any order and in any field', () => {
    expect(scoreSearchWords(['Fix the export button', 'Watchtower'], 'button watch')).not.toBeNull()
    expect(scoreSearchWords(['Fix the export button', 'Watchtower'], 'button safari')).toBeNull()
  })

  it('ignores case and accents, and matches initials', () => {
    expect(scoreSearchWords(['Perché è lento'], 'PERCHE e')).not.toBeNull()
    expect(scoreSearchWords(['Pull requests'], 'pr')).not.toBeNull()
  })

  it('prefers exact names, then prefixes, then word starts, then anything inside', () => {
    expect(rank(['Remodel', 'The model', 'Models', 'Model'], 'model')).toEqual([
      'Model',
      'Models',
      'The model',
      'Remodel',
    ])
  })

  it('weighs the name above the other fields, and matches everything when empty', () => {
    const name = scoreSearchWords(['Watchtower', 'x'], 'watch') ?? 0
    const detail = scoreSearchWords(['x', 'Watchtower'], 'watch') ?? 0
    expect(name).toBeLessThan(detail)
    expect(scoreSearchWords(['anything'], '  ')).toBe(0)
  })
})
