import type { WorkspacePreviewState } from '@watchtower/shared/schemas/workspace-preview'
import { describe, expect, it } from 'vitest'

import { createPreviewEventHub } from '../src/renderer/features/workspace/browser-preview/preview-events.js'

const ref = { ownerKey: 'owner', tabId: 'tab' }
const state = (url: string) => ({ url }) as unknown as WorkspacePreviewState

describe('preview event hub', () => {
  it('replays the latest state to a subscriber that joins after it was published', () => {
    const hub = createPreviewEventHub()
    hub.publish(ref, state('https://first.test'))
    hub.publish(ref, state('https://second.test'))
    const received: unknown[] = []

    hub.subscribe(ref, event => received.push(event))

    expect(received).toEqual([state('https://second.test')])
  })

  it('keeps the latest state across a failure and delivers later events to every subscriber', () => {
    const hub = createPreviewEventHub()
    hub.publish(ref, state('https://first.test'))
    hub.publish(ref, { _tag: 'failed', message: 'Reconnecting.' })
    const early: unknown[] = []
    const late: unknown[] = []
    hub.subscribe(ref, event => early.push(event))
    hub.subscribe(ref, event => late.push(event))

    hub.publish(ref, state('https://next.test'))

    expect(early).toEqual([state('https://first.test'), state('https://next.test')])
    expect(late).toEqual([state('https://first.test'), state('https://next.test')])
  })

  it('replays nothing for a tab that has not published a state, and stops after unsubscribe', () => {
    const hub = createPreviewEventHub()
    const received: unknown[] = []
    const unsubscribe = hub.subscribe(ref, event => received.push(event))
    hub.publish({ ownerKey: 'owner', tabId: 'other' }, state('https://other.test'))
    unsubscribe()
    hub.publish(ref, state('https://late.test'))

    expect(received).toEqual([])
  })
})
