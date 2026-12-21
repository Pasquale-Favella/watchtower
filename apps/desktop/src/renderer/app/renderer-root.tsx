import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { ReactNode } from 'react'

import { Toaster } from '@/renderer/components/ui/sonner'
import { UPDATE_RESTART_TOASTER_ID } from '@/renderer/features/updates/public'
import { hydrateWorkspaceDrafts } from '@/renderer/features/workspace/drafts/draft-atoms.js'
import { hydrateNewChatDraft } from '@/renderer/features/workspace/new-chat/new-chat-atoms.js'
import { hydrateAppVertical } from '@/renderer/platform/atoms/app-vertical-atoms.js'
import { hydratePreferences, preferencesAtom } from '@/renderer/platform/atoms/preferences-atoms'
import { periodAtom } from '@/renderer/platform/atoms/scope-atoms.js'
import { useAppearanceEffect } from '@/renderer/platform/hooks/use-appearance-effect'
import { releaseWindowQueries } from '@/renderer/platform/hooks/use-remote-query.js'
import { applyAppearance } from '@/renderer/platform/lib/appearance'
import { browserPreferenceStorage } from '@/renderer/platform/lib/preferences-browser'
import { type RendererRuntimeOwner, rendererRuntimeOwner } from '@/renderer/platform/renderer-runtime.js'

if (import.meta.hot) import.meta.hot.dispose(() => window.location.reload())

/** Called once by each window entry, before React paints or bootstrap reads Scope. */
export function initializeRendererWindow(
  browser: Window,
  options: { readonly owner?: RendererRuntimeOwner; readonly beforeDispose?: () => void } = {},
): () => void {
  const storage = browserPreferenceStorage(browser)
  const owner = options.owner ?? rendererRuntimeOwner
  const { registry } = owner
  const unsubscribe = hydratePreferences(registry, storage)
  hydrateAppVertical(registry, storage)
  // Drafts are read once per window, before any composer renders them.
  const drafts = browserDraftStorage(browser)
  hydrateNewChatDraft(registry, drafts)
  hydrateWorkspaceDrafts(registry, drafts)
  const preferences = registry.get(preferencesAtom)
  registry.set(periodAtom, preferences.defaultPeriod)
  applyAppearance(
    browser.document.documentElement,
    preferences,
    browser.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    browser.removeEventListener('beforeunload', dispose)
    try {
      options.beforeDispose?.()
    } finally {
      unsubscribe()
      releaseWindowQueries(registry)
      owner.dispose()
    }
  }
  browser.addEventListener('beforeunload', dispose)
  return dispose
}

/** The window's local storage, or null where the browser refuses access to it. */
function browserDraftStorage(browser: Window): Storage | null {
  try {
    return browser.localStorage
  } catch {
    return null
  }
}

export interface RendererRootProps {
  readonly children: ReactNode
}

export function RendererRoot({ children }: RendererRootProps) {
  return (
    <RegistryContext value={rendererRuntimeOwner.registry}>
      {children}
      <AppearanceSync />
      <AppToaster />
    </RegistryContext>
  )
}

function AppToaster() {
  const theme = useAtomValue(preferencesAtom).theme
  // Three toasts at most stay in view (the rest wait); hovering the stack expands it. Alt+T focuses it. The restart
  // countdown has a toaster of its own: it acts on its own when it ends, so other notices must never cover it.
  return (
    <>
      <Toaster theme={theme} position="bottom-right" closeButton visibleToasts={3} containerAriaLabel="Notifications" />
      <Toaster
        id={UPDATE_RESTART_TOASTER_ID}
        theme={theme}
        position="bottom-center"
        visibleToasts={1}
        hotkey={[]}
        containerAriaLabel="Restart countdown"
      />
    </>
  )
}

function AppearanceSync() {
  useAppearanceEffect()
  return null
}
