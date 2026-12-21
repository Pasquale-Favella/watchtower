import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { toast } from 'sonner'

import { workspaceProjectDialogOpenAtom } from './project-dialog-atoms.js'

/** One toast slot for the outcome of Add project, so adding twice in a row updates it in place. */
const PROJECT_ADDED_TOAST_ID = 'workspace:project-added'

export function useWorkspaceProjectDialog() {
  const isOpen = useAtomValue(workspaceProjectDialogOpenAtom)
  const setOpen = useAtomSet(workspaceProjectDialogOpenAtom)

  return {
    isOpen,
    open: () => setOpen(true),
    close: () => setOpen(false),
    /** Confirms a finished Add project with a success toast (the sidebar keeps no notice line of its own). */
    confirmAdded: (message: string) => {
      toast.success(message, { id: PROJECT_ADDED_TOAST_ID })
    },
  }
}
