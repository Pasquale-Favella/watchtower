import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { useMemo, useState } from 'react'

import { useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useSwitchBranch, useWorkspaceBranches } from '../hooks.js'
import type { CheckoutMode } from './checkout-strip-state.js'
import { errorMessage } from './composer-errors.js'

interface CheckoutChoice {
  readonly projectId: ProjectId | null
  readonly mode: CheckoutMode
  readonly baseBranch: string | null
}

/**
 * Where a new chat in a Git Project will run: its current checkout (whose branch can be switched now) or a new
 * worktree from a base branch. Keyed by Project, so choosing another Project starts again from its current checkout.
 */
export function useNewChatCheckout(
  projectId: ProjectId | null,
  mainCheckoutId: WorkspaceCheckoutId | undefined,
  gitProject: boolean,
) {
  const [choice, setChoice] = useState<CheckoutChoice>({ projectId, mode: 'local', baseBranch: null })
  const checkout = choice.projectId === projectId ? choice : { projectId, mode: 'local' as const, baseBranch: null }
  const [branchError, setBranchError] = useState<string | null>(null)
  useErrorToast('workspace:new-chat:branch', "Couldn't switch branch", branchError)
  const branchRequest = useMemo(() => (gitProject && projectId ? { projectId } : null), [gitProject, projectId])
  const branches = useWorkspaceBranches(branchRequest)
  const switchBranch = useSwitchBranch()
  const currentBranch = remoteData(branches)?.current ?? null
  const shownBranch = checkout.mode === 'worktree' ? (checkout.baseBranch ?? currentBranch) : currentBranch

  function chooseMode(mode: CheckoutMode): void {
    setBranchError(null)
    setChoice({ projectId, mode, baseBranch: checkout.baseBranch })
  }

  function selectBranch(branch: string): void {
    setBranchError(null)
    if (checkout.mode === 'worktree') {
      setChoice({ projectId, mode: 'worktree', baseBranch: branch })
      return
    }
    if (!projectId || !mainCheckoutId) return
    switchBranch
      .execute({ projectId, checkoutId: mainCheckoutId, branch })
      .catch((cause: unknown) => setBranchError(errorMessage(cause, 'Could not switch branches.')))
  }

  return {
    mode: checkout.mode,
    shownBranch,
    branches,
    switchPending: switchBranch.pending,
    chooseMode,
    selectBranch,
  }
}
