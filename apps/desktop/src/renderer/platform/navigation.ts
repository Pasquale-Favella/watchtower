import type { ChatTarget } from '@watchtower/shared/rpc/shell'
import { type RoutedSection, ROUTES, type Section, SECTIONS } from '@watchtower/shared/schemas/navigation'

export type AppVertical = 'analytics' | 'workspace'

export function routeForVertical(vertical: AppVertical): string {
  return vertical === 'workspace' ? ROUTES.workspace : ROUTES.overview
}

export function routeFor(section: RoutedSection): string {
  return ROUTES[section]
}

/** Session detail counts as `sessions`; anything unknown falls back to the index section. */
export function sectionForPath(pathname: string): Section {
  if (pathname === ROUTES.sessions || pathname.startsWith(`${ROUTES.sessions}/`)) {
    return 'sessions'
  }
  const section = SECTIONS.find(section => section !== 'settings' && ROUTES[section] === pathname)
  return section ?? 'overview'
}

type Navigate = (to: string, sourceId?: number) => void

let navigate: Navigate | null = null
let openSettings: (() => void) | null = null
let selectChat: ((chat: ChatTarget) => void) | null = null

/** Injected at startup: the router graph touches window.api at import time, which would break headless tests. */
export function setRouter(navigateImpl: Navigate): void {
  navigate = navigateImpl
}

/** Settings opens as a dialog, not a route. */
export function setSettingsOpener(open: () => void): void {
  openSettings = open
}

export function navigateToSection(section: Section): void {
  if (section === 'settings') {
    if (openSettings) openSettings()
    return
  }
  if (navigate) navigate(routeFor(section))
}

/** The selected chat is state of the Workspace feature, which platform code cannot import. */
export function setChatSelector(select: (chat: ChatTarget) => void): void {
  selectChat = select
}

export function navigateToChat(chat: ChatTarget): void {
  selectChat?.(chat)
  navigateToSection('workspace')
}

export function navigateToSession(id: string, sourceId?: number | null): void {
  if (!navigate) return
  navigate(ROUTES.sessionDetail(id), sourceId ?? undefined)
}

/** Returning restores the last Analytics route. */
export function navigateToVertical(
  vertical: AppVertical,
  destination: { readonly to: string; readonly sourceId?: number } = { to: ROUTES.overview },
): void {
  if (!navigate) return
  if (vertical === 'workspace') {
    navigate(ROUTES.workspace)
    return
  }
  navigate(destination.to, destination.sourceId)
}
