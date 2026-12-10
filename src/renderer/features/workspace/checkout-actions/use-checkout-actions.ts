import { useAtomValue } from '@effect/atom-react'
import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useState } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import type { CheckoutScope } from '@/shared/schemas/checkout-inspection.js'

import { checkoutInspectionKey } from '../right-panel/checkout-refresh-atoms.js'
import { useWorkspaceOperation } from '../use-workspace-operation.js'
import {
  checkoutCommitAtom,
  checkoutStageAtom,
  checkoutStatusQueryAtom,
  checkoutUnstageAtom,
} from './checkout-actions-atoms.js'

/** One toast slot for stage, unstage and commit, so a repeated failure updates the visible toast. */
const CHECKOUT_ACTION_TOAST_ID = 'workspace:checkout:action'

function statusFailure(result: AsyncResult.AsyncResult<unknown, unknown>): string | null {
  if (!AsyncResult.isFailure(result)) return null
  const cause = Cause.squash(result.cause)
  return cause instanceof Error ? cause.message : 'Could not read Git status.'
}

/** The checkout's Git status and the changes that stage, unstage and commit; a confirmed change refreshes the checkout. */
export function useCheckoutActions(scope: CheckoutScope) {
  const status = useAtomValue(checkoutStatusQueryAtom(checkoutInspectionKey(scope)))
  const stageCommand = useWorkspaceOperation(checkoutStageAtom)
  const unstageCommand = useWorkspaceOperation(checkoutUnstageAtom)
  const commitCommand = useWorkspaceOperation(checkoutCommitAtom)
  const [pending, setPending] = useState(false)
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setPending(true)
    try {
      await action()
      return true
    } catch (cause) {
      showErrorToast(
        CHECKOUT_ACTION_TOAST_ID,
        'Checkout update failed',
        cause instanceof Error ? cause.message : 'Could not update the checkout.',
      )
      return false
    } finally {
      setPending(false)
    }
  }
  return {
    status: Option.getOrNull(AsyncResult.value(status)),
    error: statusFailure(status),
    pending,
    stage: (paths: readonly string[]) => run(() => stageCommand({ ...scope, paths })),
    unstage: (paths: readonly string[]) => run(() => unstageCommand({ ...scope, paths })),
    commit: (message: string) => run(() => commitCommand({ ...scope, message })),
  }
}
