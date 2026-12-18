import { pullRequestRpcMessages } from '@watchtower/shared/rpc/workspace-pull-requests'
import { describe, expect, it } from 'vitest'

import {
  pullRequestFailure,
  pullRequestFailureCode,
} from '@/renderer/features/workspace/pull-requests/pull-request-presentation.js'

describe('pull request failures', () => {
  it('recognizes every message the main process sends, and nothing else', () => {
    for (const [code, message] of Object.entries(pullRequestRpcMessages))
      expect(pullRequestFailureCode(message)).toBe(code)
    expect(pullRequestFailureCode('Application connection unavailable. Reconnecting.')).toBeNull()
  })

  it('offers Settings only where Settings can fix it, and retry only where it can help', () => {
    const shown = (code: keyof typeof pullRequestRpcMessages) =>
      pullRequestFailure(pullRequestRpcMessages[code], 'merge request')
    expect(shown('unauthenticated')).toMatchObject({ title: 'Not signed in', settings: true, retry: true })
    expect(shown('unsupported')).toMatchObject({ title: 'No supported forge', settings: true, retry: false })
    expect(shown('unsupported').description).toContain('self-hosted')
    expect(shown('disabled')).toMatchObject({ settings: true, retry: false })
    expect(shown('not-found')).toMatchObject({ title: 'Merge request not found', settings: false, retry: true })
    expect(shown('conflict').title).toBe('Merge request changed')
    expect(shown('output-limit')).toMatchObject({ settings: false, retry: false })
  })

  it('keeps an unknown message as the description with a generic title', () => {
    expect(pullRequestFailure('Application connection unavailable. Reconnecting.', 'pull request')).toEqual({
      title: 'Could not load pull requests',
      description: 'Application connection unavailable. Reconnecting.',
      settings: false,
      retry: true,
    })
  })
})
