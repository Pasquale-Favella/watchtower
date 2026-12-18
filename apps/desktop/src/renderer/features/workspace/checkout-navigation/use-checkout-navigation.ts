import { useAtomSet } from '@effect/atom-react'
import type { CheckoutEditor } from '@watchtower/shared/rpc/checkout-navigation'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { EditorPosition } from '@watchtower/shared/schemas/external-editors'
import { useEffect, useRef, useState } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { useWorkspaceOperation } from '../use-workspace-operation.js'
import { downloadCheckoutFileAtom, openCheckoutFileAtom, revealCheckoutFileAtom } from './checkout-navigation-atoms.js'
import { useExternalEditors } from './use-external-editors.js'

/** One toast slot for open, reveal and download, so a repeated failure updates the visible toast. */
const CHECKOUT_NAVIGATION_TOAST_ID = 'workspace:checkout:navigation'

export function useOpenCheckoutFile() {
  return useAtomSet(openCheckoutFileAtom, { mode: 'promise' })
}

export function useCheckoutNavigation(scope: CheckoutScope, path: string | null) {
  const downloadFile = useWorkspaceOperation(downloadCheckoutFileAtom)
  const openFile = useAtomSet(openCheckoutFileAtom, { mode: 'promise' })
  const revealFile = useAtomSet(revealCheckoutFileAtom, { mode: 'promise' })
  const editors = useExternalEditors()
  const [pending, setPending] = useState(false)
  const locked = useRef(false)
  const commands = useRef({ openFile, revealFile })
  useEffect(() => {
    commands.current = { openFile, revealFile }
  })
  async function run(title: string, operation: () => Promise<void>): Promise<boolean> {
    if (!path || locked.current) return false
    locked.current = true
    setPending(true)
    try {
      await operation()
      return true
    } catch (cause) {
      showErrorToast(
        CHECKOUT_NAVIGATION_TOAST_ID,
        title,
        cause instanceof Error ? cause.message : 'Could not open this file.',
      )
      return false
    } finally {
      locked.current = false
      setPending(false)
    }
  }
  return {
    download: async (): Promise<boolean> =>
      path
        ? run("Couldn't download file", async () => {
            await downloadFile({ ...scope, path })
          })
        : false,
    editors,
    pending,
    /** Opens the file in `selected` (remembered for the next open), else in the preferred editor. */
    open: async (selected?: CheckoutEditor, position: EditorPosition = {}): Promise<boolean> => {
      if (!path) return false
      const editor = selected ?? editors.preferred?.id
      if (selected) editors.remember(selected)
      return run("Couldn't open file", () =>
        commands.current.openFile({ ...scope, path, ...(editor ? { editor } : {}), ...position }),
      )
    },
    reveal: async (): Promise<boolean> =>
      path ? run("Couldn't reveal file", () => commands.current.revealFile({ ...scope, path })) : false,
  }
}
