import { describe, expect, it } from 'vitest'

import { effortLevelsOf, refusesEffort } from '../src/agent-efforts.js'

describe('the effort levels of a model', () => {
  const own = { modes: [{ id: 'high' }] }

  it('keeps no effort apart from an unknown one', () => {
    expect(effortLevelsOf({ modes: [] })).toEqual([])
    expect(effortLevelsOf({})).toBeNull()
    expect(effortLevelsOf(undefined)).toBeNull()
  })

  it('refuses a level only when the model is known to lack it', () => {
    expect(refusesEffort(own, 'high')).toBe(false)
    expect(refusesEffort(own, 'max')).toBe(true)
    expect(refusesEffort({ modes: [] }, 'high')).toBe(true)
    expect(refusesEffort({}, 'high')).toBe(false)
  })
})
