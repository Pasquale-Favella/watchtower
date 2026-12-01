import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { ReactNode } from 'react'

import { type RendererRuntimeOwner, rendererRuntimeOwner } from '@/renderer/app/renderer-runtime.js'
import { Toaster } from '@/renderer/components/ui/sonner'
import { hydratePreferences, preferencesAtom } from '@/renderer/features/settings/preferences-atoms'
import { hydrateWorkspaceDrafts } from '@/renderer/features/workspace/draft-atoms.js'
import { hydrateNewChatDraft } from '@/renderer/features/workspace/new-chat-atoms.js'
import { applyAppearance } from '@/renderer/shared/lib/appearance'
import { browserPreferenceStorage } from '@/renderer/shared/lib/preferences-browser'
import { hydrateAppVertical } from '@/renderer/stores/atoms/app-vertical.js'
import { periodAtom } from '@/renderer/stores/atoms/scope.js'
import { releaseWindowQueries } from '@/renderer/stores/hooks/use-remote-query.js'
import { useAppearanceEffect } from '@/renderer/stores/hooks/use-appearance-effect'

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
  return <Toaster theme={theme} position="bottom-right" closeButton />
}

function AppearanceSync() {
  useAppearanceEffect()
  return null
}
