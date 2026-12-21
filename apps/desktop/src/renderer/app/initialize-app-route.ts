import { router } from '@/renderer/app/router.js'
import { appVerticalAtom } from '@/renderer/platform/atoms/app-vertical-atoms.js'
import { openSettings } from '@/renderer/platform/atoms/settings-dialog-atoms.js'
import { routeForVertical, setSettingsOpener } from '@/renderer/platform/navigation.js'
import { registry } from '@/renderer/platform/renderer-runtime.js'

/** Apply the registry's hydrated vertical before RouterProvider starts loading routes. */
export function initializeAppRoute(): void {
  setSettingsOpener(() => openSettings(registry))
  const initialRoute = routeForVertical(registry.get(appVerticalAtom))
  if (router.history.location.pathname === '/workspace' && initialRoute !== '/workspace') {
    router.history.replace(initialRoute)
  }
}
