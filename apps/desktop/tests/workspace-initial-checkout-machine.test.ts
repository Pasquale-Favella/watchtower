import {
  projectIdSchema,
  type WorkspaceCheckout,
  workspaceCheckoutIdSchema,
} from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'

import {
  type InitialCheckoutChoice,
  type InitialCheckoutEvent,
  type InitialCheckoutState,
  initialCheckoutState,
  transitionInitialCheckout,
} from '@/renderer/features/workspace/composer/initial-checkout-machine.js'

const checkout: WorkspaceCheckout = {
  id: workspaceCheckoutIdSchema.make('parent-checkout'),
  projectId: projectIdSchema.make('project'),
  kind: 'main',
  path: '/repo',
  branch: 'main',
  createdAt: '2026-11-05T12:00:00.000Z',
  archivedAt: null,
}
const choice: InitialCheckoutChoice = {
  checkout,
  mode: 'worktree',
  baseBranch: 'main',
  branches: {
    current: 'main',
    branches: [{ name: 'main', current: true, isDefault: true, worktreePath: null }],
    truncated: false,
  },
}
const intent = { commandId: 'create-1', projectId: checkout.projectId, baseBranch: 'main' }
const retrying: InitialCheckoutState = { intent }

describe('initial checkout machine', () => {
  it.each<{
    readonly name: string
    readonly from: InitialCheckoutState
    readonly event: InitialCheckoutEvent
    readonly state: InitialCheckoutState
    readonly effect: unknown
  }>([
    {
      name: 'a local choice uses the current checkout',
      from: retrying,
      event: { type: 'prepare', choice: { ...choice, mode: 'local' } },
      state: retrying,
      effect: { type: 'use-checkout', checkout },
    },
    {
      name: 'an invalid worktree choice is rejected',
      from: initialCheckoutState,
      event: { type: 'prepare', choice: { ...choice, branches: null } },
      state: initialCheckoutState,
      effect: { type: 'reject', message: 'Wait for the repository branches before creating a worktree.' },
    },
    {
      name: 'a first worktree choice asks for a command id',
      from: initialCheckoutState,
      event: { type: 'prepare', choice },
      state: initialCheckoutState,
      effect: { type: 'allocate-command', choice },
    },
    {
      name: 'an allocated command becomes the retained intent',
      from: initialCheckoutState,
      event: { type: 'command-allocated', choice, commandId: 'create-1' },
      state: retrying,
      effect: { type: 'create-worktree', request: intent },
    },
    {
      name: 'a retry of the same choice reuses the uncertain command',
      from: retrying,
      event: { type: 'prepare', choice },
      state: retrying,
      effect: { type: 'create-worktree', request: intent },
    },
    {
      name: 'another base branch asks for a new command',
      from: retrying,
      event: { type: 'prepare', choice: { ...choice, baseBranch: 'feature' } },
      state: retrying,
      effect: { type: 'allocate-command', choice: { ...choice, baseBranch: 'feature' } },
    },
    {
      name: 'a failed creation keeps the intent',
      from: retrying,
      event: { type: 'worktree-failed' },
      state: retrying,
      effect: null,
    },
    {
      name: 'a confirmed creation forgets the intent',
      from: retrying,
      event: { type: 'worktree-created' },
      state: initialCheckoutState,
      effect: null,
    },
  ])('$name', ({ from, event, state, effect }) => {
    const transition = transitionInitialCheckout(from, event)
    expect(transition.state).toEqual(state)
    expect(transition.effect).toEqual(effect)
  })
})
