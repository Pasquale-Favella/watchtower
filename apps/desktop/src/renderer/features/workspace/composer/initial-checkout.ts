import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'

import {
  type CreateWorktreeRequest,
  type InitialCheckoutChoice,
  type InitialCheckoutEvent,
  type InitialCheckoutState,
  initialCheckoutState,
  transitionInitialCheckout,
} from './initial-checkout-machine.js'

export { type InitialCheckoutChoice, initialWorktreeError } from './initial-checkout-machine.js'

/** Retains the worktree command identity if its result needs to be retried. */
export function createInitialCheckoutPreparation(newCommandId: () => string) {
  let state: InitialCheckoutState = initialCheckoutState
  const step = (event: InitialCheckoutEvent) => {
    const transition = transitionInitialCheckout(state, event)
    state = transition.state
    return transition.effect
  }
  return async function prepare(
    choice: InitialCheckoutChoice,
    createWorktree: (request: CreateWorktreeRequest) => Promise<WorkspaceCheckout>,
  ): Promise<WorkspaceCheckout> {
    let effect = step({ type: 'prepare', choice })
    if (effect?.type === 'allocate-command')
      effect = step({ type: 'command-allocated', choice, commandId: newCommandId() })
    if (effect?.type === 'use-checkout') return effect.checkout
    if (effect?.type !== 'create-worktree')
      throw new Error(effect?.type === 'reject' ? effect.message : 'Unexpected state.')
    let checkout: WorkspaceCheckout
    try {
      checkout = await createWorktree(effect.request)
    } catch (error) {
      step({ type: 'worktree-failed' })
      throw error
    }
    step({ type: 'worktree-created' })
    return checkout
  }
}
