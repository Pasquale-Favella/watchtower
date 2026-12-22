import type { CheckoutBranches } from '@watchtower/shared/schemas/checkout'
import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'

import type { WorkspaceRequest } from '../lib.js'
import type { CheckoutMode } from './checkout-strip-state.js'

/** Pure state machine; `initial-checkout.ts` performs the effects and feeds their outcome back. */

export interface InitialCheckoutChoice {
  readonly mode: CheckoutMode
  readonly checkout: WorkspaceCheckout
  readonly baseBranch: string | null
  readonly branches: CheckoutBranches | null
}

export type CreateWorktreeRequest = WorkspaceRequest<'workspace:createWorktree'>

export interface InitialCheckoutState {
  /** Not confirmed yet; a retry of the same choice reuses its command id. */
  readonly intent: CreateWorktreeRequest | null
}

export const initialCheckoutState: InitialCheckoutState = { intent: null }

export type InitialCheckoutEvent =
  | { readonly type: 'prepare'; readonly choice: InitialCheckoutChoice }
  | { readonly type: 'command-allocated'; readonly choice: InitialCheckoutChoice; readonly commandId: string }
  | { readonly type: 'worktree-created' }
  /** The result is uncertain, so the intent stays and a retry repeats the same command. */
  | { readonly type: 'worktree-failed' }

export type InitialCheckoutEffect =
  | { readonly type: 'use-checkout'; readonly checkout: WorkspaceCheckout }
  | { readonly type: 'reject'; readonly message: string }
  | { readonly type: 'allocate-command'; readonly choice: InitialCheckoutChoice }
  | { readonly type: 'create-worktree'; readonly request: CreateWorktreeRequest }

export interface InitialCheckoutTransition {
  readonly state: InitialCheckoutState
  readonly effect: InitialCheckoutEffect | null
}

export function initialWorktreeError(choice: InitialCheckoutChoice): string | null {
  if (choice.mode !== 'worktree') return null
  if (choice.checkout.kind === 'directory') return 'New worktrees require a Git repository.'
  if (!choice.branches) return 'Wait for the repository branches before creating a worktree.'
  if (choice.branches.branches.length === 0) return 'Create a commit in this repository before creating a worktree.'
  if (!choice.baseBranch) return 'Choose a base branch for the new worktree.'
  return null
}

function prepare(state: InitialCheckoutState, choice: InitialCheckoutChoice): InitialCheckoutTransition {
  if (choice.mode === 'local') return { state, effect: { type: 'use-checkout', checkout: choice.checkout } }
  const error = initialWorktreeError(choice)
  if (error) return { state, effect: { type: 'reject', message: error } }
  const { intent } = state
  if (intent?.projectId === choice.checkout.projectId && intent.baseBranch === choice.baseBranch)
    return { state, effect: { type: 'create-worktree', request: intent } }
  return { state, effect: { type: 'allocate-command', choice } }
}

export function transitionInitialCheckout(
  state: InitialCheckoutState,
  event: InitialCheckoutEvent,
): InitialCheckoutTransition {
  switch (event.type) {
    case 'prepare':
      return prepare(state, event.choice)
    case 'command-allocated': {
      const { choice } = event
      if (!choice.baseBranch)
        return { state, effect: { type: 'reject', message: 'Choose a base branch for the new worktree.' } }
      const intent = { commandId: event.commandId, projectId: choice.checkout.projectId, baseBranch: choice.baseBranch }
      return { state: { intent }, effect: { type: 'create-worktree', request: intent } }
    }
    case 'worktree-created':
      return { state: initialCheckoutState, effect: null }
    case 'worktree-failed':
      return { state, effect: null }
  }
}
