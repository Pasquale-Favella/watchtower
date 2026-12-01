import { request } from 'node:http'

import * as Effect from 'effect/Effect'

const MAX_URL_LENGTH = 16_384
const codeRedirect = 'https://antigravity.google/oauth-callback'
const authPrefix = 'Open the following link to authenticate the ACP server: '
export const browserMarker = 'WATCHTOWER_ANTIGRAVITY_AUTH_URL='

export interface AntigravityAuthorization {
  readonly authorizationUrl: string
  readonly redirectUri: string
  readonly state: string
}

function parseUrl(value: string): URL | null {
  return value.length <= MAX_URL_LENGTH && !/\s/.test(value) ? URL.parse(value) : null
}

function safeUrl(url: URL): boolean {
  return !url.username && !url.password && !url.hash
}

export function parseAntigravityAuthorizationUrl(
  authorizationUrl: string,
  kind: 'code' | 'loopback',
): AntigravityAuthorization | undefined {
  const url = parseUrl(authorizationUrl)
  if (!url || !safeUrl(url) || url.origin !== 'https://accounts.google.com') return undefined
  const expectedPath = kind === 'code' ? '/o/oauth2/auth' : '/o/oauth2/v2/auth'
  if (url.pathname !== expectedPath) return undefined
  const params = url.searchParams
  if (['state', 'redirect_uri', 'response_type'].some(key => params.getAll(key).length !== 1)) return undefined
  const state = params.get('state')
  const redirectUri = params.get('redirect_uri')
  if (!state || state.length > 512 || /\s/.test(state) || !redirectUri || params.get('response_type') !== 'code')
    return undefined
  if (kind === 'code') {
    if (redirectUri !== codeRedirect) return undefined
  } else {
    const redirect = parseUrl(redirectUri)
    if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/$/.test(redirectUri) || !redirect || Number(redirect.port) < 1024)
      return undefined
  }
  return { authorizationUrl, redirectUri, state }
}

function matchingCallback(pending: AntigravityAuthorization, value: string): URL | undefined {
  const url = parseUrl(value)
  if (
    !url ||
    !safeUrl(url) ||
    url.origin + url.pathname !== pending.redirectUri ||
    url.searchParams.getAll('state').length !== 1 ||
    url.searchParams.get('state') !== pending.state
  )
    return undefined
  const issuers = url.searchParams.getAll('iss')
  if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== 'https://accounts.google.com')) return undefined
  return url
}

export function antigravityLoginResponse(pending: AntigravityAuthorization, response: string): string | undefined {
  if (/[\r\n]/.test(response)) return undefined
  const value = response.trim()
  if (/^[\w./~-]{1,2048}$/.test(value)) return value
  const url = matchingCallback(pending, value)
  if (url?.searchParams.getAll('code').length === 1 && url.searchParams.get('code') && !url.searchParams.has('error'))
    return value
  return undefined
}

export function antigravityLoopbackResponse(pending: AntigravityAuthorization, response: string): URL | undefined {
  const url = matchingCallback(pending, response.trim())
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return undefined
  const codes = url.searchParams.getAll('code')
  const errors = url.searchParams.getAll('error')
  if ((codes.length === 1 && codes[0] && !errors.length) || (errors.length === 1 && errors[0] && !codes.length))
    return url
  return undefined
}

export function authorizationFromLine(line: string, kind: 'code' | 'loopback'): AntigravityAuthorization | undefined {
  const value = line.trim()
  if (value.startsWith(authPrefix)) return parseAntigravityAuthorizationUrl(value.slice(authPrefix.length), kind)
  if (kind === 'code') return parseAntigravityAuthorizationUrl(value, kind)
  if (!value.startsWith(browserMarker)) return undefined
  return parseAntigravityAuthorizationUrl(value.slice(browserMarker.length), kind)
}

export function forwardAntigravityCallback(url: URL): Effect.Effect<boolean> {
  return Effect.callback<boolean>(resume => {
    const outgoing = request(url, { agent: false }, incoming => {
      incoming.once('error', () => resume(Effect.succeed(false)))
      incoming.once('end', () =>
        resume(
          Effect.succeed(incoming.statusCode !== undefined && incoming.statusCode >= 200 && incoming.statusCode < 300),
        ),
      )
      incoming.resume()
    })
    outgoing.once('error', () => resume(Effect.succeed(false)))
    outgoing.end()
    return Effect.sync(() => outgoing.destroy()).pipe(Effect.asVoid)
  }).pipe(
    Effect.timeoutOption('10 seconds'),
    Effect.map(result => result._tag === 'Some' && result.value),
  )
}
