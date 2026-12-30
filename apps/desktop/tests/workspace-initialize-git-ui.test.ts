import { workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import {
  INITIALIZE_GIT_BUSY_REASON,
  initializeGitBlockedReason,
  shouldShowInitializeGit,
} from '@/renderer/features/workspace/conversation-details/initialize-git-visibility.js'

const checkoutId = Schema.decodeUnknownSync(workspaceCheckoutIdSchema)('checkout')
const directory = { project: {}, mainCheckout: { id: checkoutId, kind: 'directory' as const } }

describe('Initialize Git while an agent runs', () => {
  it('blocks the row with an explanation only while a run is active', () => {
    expect(initializeGitBlockedReason(true)).toBe(INITIALIZE_GIT_BUSY_REASON)
    expect(INITIALIZE_GIT_BUSY_REASON).toBe('Wait for the agent to finish.')
    expect(initializeGitBlockedReason(false)).toBeNull()
    expect(initializeGitBlockedReason(undefined)).toBeNull()
  })
})

describe('Initialize Git in conversation details', () => {
  it('appears for a directory main checkout in a task and in a draft', () => {
    expect(shouldShowInitializeGit(directory, checkoutId)).toBe(true)
    expect(shouldShowInitializeGit(directory)).toBe(true)
  })

  it('stays hidden for managed projects, Git checkouts, other checkouts, and missing project data', () => {
    expect(shouldShowInitializeGit({ ...directory, project: { isScratch: true } }, checkoutId)).toBe(false)
    expect(shouldShowInitializeGit({ ...directory, project: { isCoach: true } }, checkoutId)).toBe(false)
    expect(shouldShowInitializeGit({ ...directory, project: { isDirector: true } }, checkoutId)).toBe(false)
    expect(shouldShowInitializeGit({ ...directory, mainCheckout: { id: checkoutId, kind: 'main' } })).toBe(false)
    expect(shouldShowInitializeGit(directory, Schema.decodeUnknownSync(workspaceCheckoutIdSchema)('other'))).toBe(false)
    expect(shouldShowInitializeGit(null)).toBe(false)
  })
})
