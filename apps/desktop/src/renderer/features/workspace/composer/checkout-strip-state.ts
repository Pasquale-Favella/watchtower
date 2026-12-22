/** `local` is the Project's checkout as it is, `worktree` a fresh one on a new branch. */
export type CheckoutMode = 'local' | 'worktree'

/** A new worktree names the branch it starts from. */
export function branchTriggerLabel(mode: CheckoutMode, locked: boolean, branch: string | null): string {
  if (!branch) return 'Detached HEAD'
  return mode === 'worktree' && !locked ? `From ${branch}` : branch
}
