import { useAtomSet } from '@effect/atom-react'
import type { CheckoutEditor } from '@watchtower/shared/rpc/checkout-navigation'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { EditorPosition } from '@watchtower/shared/schemas/external-editors'
import { useEffect, useRef, useState } from 'react'

import { reportOperation } from '@/renderer/platform/lib/error-toast.js'

import { checkoutInspectionKey } from '../right-panel/checkout-refresh-atoms.js'
import { useWorkspaceOperation } from '../use-workspace-operation.js'
import { downloadCheckoutFileAtom, openCheckoutFileAtom, revealCheckoutFileAtom } from './checkout-navigation-atoms.js'
import { useExternalEditors } from './use-external-editors.js'

const NAVIGATION_FAILURE_TITLE = {
  download: "Couldn't download file",
  open: "Couldn't open file",
  reveal: "Couldn't reveal file",
}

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
  async function run(action: keyof typeof NAVIGATION_FAILURE_TITLE, operation: () => Promise<void>): Promise<boolean> {
    if (!path || locked.current) return false
    locked.current = true
    setPending(true)
    try {
      return await reportOperation(
        `workspace:checkout:${checkoutInspectionKey(scope)}:${action}:${path}`,
        NAVIGATION_FAILURE_TITLE[action],
        operation(),
        cause => (cause instanceof Error ? cause.message : 'Could not open this file.'),
      )
    } finally {
      locked.current = false
      setPending(false)
    }
  }
  return {
    download: async (): Promise<boolean> =>
      path
        ? run('download', async () => {
            await downloadFile({ ...scope, path })
          })
        : false,
    editors,
    pending,
    /** `selected` is remembered for the next open. */
    open: async (selected?: CheckoutEditor, position: EditorPosition = {}): Promise<boolean> => {
      if (!path) return false
      const editor = selected ?? editors.preferred?.id
      if (selected) editors.remember(selected)
      return run('open', () =>
        commands.current.openFile({ ...scope, path, ...(editor ? { editor } : {}), ...position }),
      )
    },
    reveal: async (): Promise<boolean> =>
      path ? run('reveal', () => commands.current.revealFile({ ...scope, path })) : false,
  }
}
