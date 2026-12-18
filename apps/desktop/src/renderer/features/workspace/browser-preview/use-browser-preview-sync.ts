import type { WorkspacePreviewShortcut, WorkspacePreviewState } from '@watchtower/shared/schemas/workspace-preview'
import { type RefObject, useEffect, useEffectEvent, useRef } from 'react'

export interface PickOperation {
  readonly identity: string
  cancelled: boolean
}

/** Cancels the element pick still running for a tab when that tab's identity changes or the preview unmounts. */
export function useCancelPickOnExit(
  pickOperation: RefObject<PickOperation | null>,
  cancelPick: (ownerKey: string, tabId: string) => Promise<unknown>,
  identity: string,
  ownerKey: string,
  tabId: string,
): void {
  const cancel = useEffectEvent((owner: string, tab: string) => {
    void cancelPick(owner, tab).catch(() => undefined)
  })
  useEffect(
    () => () => {
      const operation = pickOperation.current
      if (operation?.identity !== identity) return
      operation.cancelled = true
      pickOperation.current = null
      cancel(ownerKey, tabId)
    },
    [pickOperation, identity, ownerKey, tabId],
  )
}

/** Mirrors the page URL into the address field unless the user is typing in it. */
export function useAddressInputSync(inputRef: RefObject<HTMLInputElement | null>, url: string): void {
  const sync = useEffectEvent((next: string) => {
    const input = inputRef.current
    if (input && document.activeElement !== input) input.value = next
  })
  useEffect(() => {
    sync(url)
  }, [url])
}

/** Reports the page title to the owner whenever the title or the URL changes. */
export function useReportedBrowserTitle(
  onTitleChange: ((title: string) => void) | undefined,
  title: string | undefined,
  url: string,
): void {
  const report = useEffectEvent((next: string) => onTitleChange?.(next))
  useEffect(() => {
    report(title || url || 'Browser')
  }, [title, url])
}

/** Opens a new tab when the page asks for a popup. The first state seen only records the sequence. */
export function useBrowserPopupTabs(
  state: WorkspacePreviewState | null,
  onNewTab: ((url: string) => void) | undefined,
): void {
  const popupSequence = useRef<number | null>(null)
  const handle = useEffectEvent((next: WorkspacePreviewState | null) => {
    if (!next) return
    if (popupSequence.current !== null && popupSequence.current !== next.popupSequence && next.popupUrl)
      onNewTab?.(next.popupUrl)
    popupSequence.current = next.popupSequence
  })
  useEffect(() => {
    handle(state)
  }, [state])
}

function focusAddressBar(focusApp: () => Promise<unknown>, inputRef: RefObject<HTMLInputElement | null>): void {
  void focusApp().then(
    () => {
      inputRef.current?.focus()
      inputRef.current?.select()
    },
    () => undefined,
  )
}

/** Routes a keyboard shortcut pressed inside the embedded page. The first state seen only records the sequence. */
export function useBrowserShortcuts(
  state: WorkspacePreviewState | null,
  inputRef: RefObject<HTMLInputElement | null>,
  focusApp: () => Promise<unknown>,
  onShortcut: ((action: Exclude<WorkspacePreviewShortcut, 'address'>) => void) | undefined,
  onNewTab: ((url: string) => void) | undefined,
): void {
  const shortcutSequence = useRef<number | null>(null)
  const handle = useEffectEvent((next: WorkspacePreviewState | null) => {
    if (!next) return
    const fresh = shortcutSequence.current !== null && shortcutSequence.current !== next.shortcutSequence
    shortcutSequence.current = next.shortcutSequence
    const shortcut = next.shortcut
    if (!fresh || !shortcut) return
    if (shortcut === 'address') focusAddressBar(focusApp, inputRef)
    else if (onShortcut) onShortcut(shortcut)
    else if (shortcut === 'new-tab') onNewTab?.('')
  })
  useEffect(() => {
    handle(state)
  }, [state])
}
