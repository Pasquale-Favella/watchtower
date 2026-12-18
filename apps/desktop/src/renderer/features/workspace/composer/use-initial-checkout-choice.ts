import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import { useState } from 'react'

import { useCreateWorktree } from '../hooks.js'
import type { CheckoutMode } from './checkout-strip-state.js'
import { createInitialCheckoutPreparation, type InitialCheckoutChoice } from './initial-checkout.js'
import { useExclusiveTask } from './use-exclusive-task.js'

/**
 * Where a chat that has not started yet will run: the current checkout or a new worktree from a base branch. The
 * worktree is created on send (`prepare`), keeping its command id across retries of the same choice.
 */
export function useInitialCheckoutChoice() {
  const [mode, setMode] = useState<CheckoutMode>('local')
  const [baseBranch, setBaseBranch] = useState<string | null>(null)
  const [createdCheckout, setCreatedCheckout] = useState<WorkspaceCheckout | null>(null)
  const [preparation] = useState(() => createInitialCheckoutPreparation(() => crypto.randomUUID()))
  const createWorktree = useCreateWorktree()
  const task = useExclusiveTask()

  function chooseMode(next: CheckoutMode): void {
    setMode(next)
    setBaseBranch(null)
  }

  /** Creates the chosen checkout; null while another preparation runs. The created worktree becomes the choice. */
  function prepare(choice: InitialCheckoutChoice): Promise<WorkspaceCheckout> | null {
    return task.run(() =>
      preparation(choice, createWorktree.execute).then(checkout => {
        setCreatedCheckout(checkout)
        setMode('local')
        setBaseBranch(null)
        return checkout
      }),
    )
  }

  return {
    mode,
    chooseMode,
    baseBranch,
    setBaseBranch,
    createdCheckout,
    preparing: task.pending,
    isPreparing: task.isRunning,
    prepare,
  }
}
