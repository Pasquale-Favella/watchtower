import { router } from '@/renderer/app/router.js'
import { selectWorkspaceChat } from '@/renderer/features/workspace/public.js'
import { appVerticalAtom } from '@/renderer/platform/atoms/app-vertical-atoms.js'
import { openSettings, setSettingsOpenAtom } from '@/renderer/platform/atoms/settings-dialog-atoms.js'
import { routeForVertical, setChatSelector, setSettingsOpener } from '@/renderer/platform/navigation.js'
import { registry } from '@/renderer/platform/renderer-runtime.js'

/** Must run before RouterProvider starts loading routes. */
export function initializeAppRoute(): void {
  setSettingsOpener(() => openSettings(registry))
  setChatSelector(chat => {
    registry.set(setSettingsOpenAtom, false)
    selectWorkspaceChat(registry, chat)
  })
  const initialRoute = routeForVertical(registry.get(appVerticalAtom))
  if (router.history.location.pathname === '/workspace' && initialRoute !== '/workspace') {
    router.history.replace(initialRoute)
  }
}
