import { randomBytes, timingSafeEqual } from 'node:crypto'

import type { ServerBootstrap } from '@watchtower/shared/rpc/host'

/**
 * `host` is the desktop shell: a client on one connection and the server of its capabilities on the
 * other.
 */
export type ServerConnectionRole = 'app' | 'panel' | 'beacon' | 'host'

export type ServerTokens = ServerBootstrap['tokens']

/** For a server started without a shell. */
export const generateServerTokens = (): ServerTokens => ({
  app: randomBytes(32).toString('base64url'),
  panel: randomBytes(32).toString('base64url'),
  beacon: randomBytes(32).toString('base64url'),
  host: randomBytes(32).toString('base64url'),
})

const sameToken = (presented: string, expected: string): boolean => {
  const a = Buffer.from(presented)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Compared in constant time. */
export const roleForToken = (tokens: ServerTokens, presented: string | undefined): ServerConnectionRole | undefined => {
  if (!presented) return undefined
  for (const role of ['app', 'panel', 'beacon', 'host'] as const) if (sameToken(presented, tokens[role])) return role
  return undefined
}
