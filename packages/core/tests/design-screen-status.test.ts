import { designScreenChanged } from '@watchtower/shared/schemas/design'
import { describe, expect, it } from 'vitest'

import { moveScreenStatus } from '../src/domain/design/screen-status.js'

const user = { _tag: 'user' } as const
const agent = { _tag: 'agent', name: 'Designer' } as const

describe('screen status', () => {
  it('approves the current version for the user', () => {
    expect(moveScreenStatus({ status: 'review', version: 4, approvedVersion: 2 }, 'approved', user)).toEqual({
      status: 'approved',
      approvedVersion: 4,
    })
  })

  it('refuses an agent that approves', () => {
    expect(moveScreenStatus({ status: 'review', version: 4, approvedVersion: null }, 'approved', agent)).toBeNull()
  })

  it('lets an agent implement only the version the user approved', () => {
    const implement = (version: number, status: 'approved' | 'review') =>
      moveScreenStatus({ status, version, approvedVersion: 4 }, 'implemented', agent)
    expect(implement(4, 'approved')).toEqual({ status: 'implemented', approvedVersion: 4 })
    expect(implement(5, 'approved')).toBeNull()
    expect(implement(4, 'review')).toBeNull()
  })

  it('reports an approved screen that was edited, never a draft', () => {
    expect(designScreenChanged({ status: 'approved', version: 5, approvedVersion: 4 })).toBe(true)
    expect(designScreenChanged({ status: 'implemented', version: 4, approvedVersion: 4 })).toBe(false)
    expect(designScreenChanged({ status: 'draft', version: 5, approvedVersion: 4 })).toBe(false)
  })
})
