/**
 * Which process answers a window's request (ADR 0060). The desktop shell answers what needs a native window, dialog or
 * the updater; the Watchtower server answers everything else. A window keeps one logical RPC client: its preload
 * routes each request to the owner of its tag, so renderer code never names a process.
 */
export const DESKTOP_APPLICATION_TAGS = [
  'shell:events',
  'shell:notice',
  'shell:open-external',
  'shell:open-settings',
  'preview:bind',
  'preview:tabs',
  'preview:tabEvents',
  'preview:configure',
  'preview:pick',
  'preview:cancelPick',
  'preview:capture',
  'preview:focusApp',
  'preview:open',
  'preview:navigate',
  'preview:command',
  'preview:layout',
  'preview:close',
  'preview:adopt',
  'preview:events',
  'updates:status',
  'updates:check',
  'updates:download',
  'updates:install',
] as const

/** The orb windows' shell commands: placement, dragging, the panel and opening the app. */
export const DESKTOP_ORB_TAGS = ['shell:events', 'shell:notice', 'orb:placement', 'orb:command'] as const

export type DesktopApplicationTag = (typeof DESKTOP_APPLICATION_TAGS)[number]
export type DesktopOrbTag = (typeof DESKTOP_ORB_TAGS)[number]

export type RpcWindowRole = 'app' | 'panel' | 'beacon'

const desktopTags: Readonly<Record<RpcWindowRole, ReadonlySet<string>>> = {
  app: new Set(DESKTOP_APPLICATION_TAGS),
  panel: new Set(DESKTOP_ORB_TAGS),
  beacon: new Set(DESKTOP_ORB_TAGS),
}

/** The process that serves `tag` to a window of `role`. */
export const rpcRouteFor = (role: RpcWindowRole, tag: string): 'desktop' | 'server' =>
  desktopTags[role].has(tag) ? 'desktop' : 'server'
