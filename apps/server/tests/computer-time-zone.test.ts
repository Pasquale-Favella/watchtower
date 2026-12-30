import { afterEach, describe, expect, it } from 'vitest'

import { computerTimeZone } from '../src/workspace/computer-time-zone.js'

const original = process.env.TZ

describe('computer time zone', () => {
  afterEach(() => {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  })

  it('keeps the one the user set', () => {
    process.env.TZ = 'Europe/Rome'
    expect(computerTimeZone()).toBe('Europe/Rome')
  })

  it.each(['', ':/etc/localtime', 'Nowhere'])('names a usable one for TZ=%j', value => {
    process.env.TZ = value
    const zone = computerTimeZone()
    expect(() => new Intl.DateTimeFormat('en-US', { timeZone: zone })).not.toThrow()
    expect(zone).not.toBe('Etc/Unknown')
    expect(zone).toBeTypeOf('string')
  })
})
