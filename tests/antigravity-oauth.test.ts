import { describe, expect, it } from 'vitest'

import {
  antigravityLoginResponse,
  parseAntigravityAuthorizationUrl,
} from '@/infrastructure/agent-harnesses/antigravity/oauth.js'

describe('Antigravity code login', () => {
  const redirect = 'https://antigravity.google/oauth-callback'
  const url =
    'https://accounts.google.com/o/oauth2/auth?' +
    new URLSearchParams({
      redirect_uri: redirect,
      state: 'login-state',
      response_type: 'code',
    })

  it('accepts Google code login and validates responses against its state', () => {
    const pending = parseAntigravityAuthorizationUrl(url, 'code')!
    expect(pending.redirectUri).toBe(redirect)
    expect(antigravityLoginResponse(pending, '4/abcd_-')).toBe('4/abcd_-')
    expect(antigravityLoginResponse(pending, 'one\ntwo')).toBeUndefined()
    expect(antigravityLoginResponse(pending, redirect + '?code=one&state=other')).toBeUndefined()
    expect(antigravityLoginResponse(pending, redirect + '?code=one&state=login-state')).toBe(
      redirect + '?code=one&state=login-state',
    )
    expect(
      parseAntigravityAuthorizationUrl(url.replace('accounts.google.com', 'accounts.google.com.example.org'), 'code'),
    ).toBeUndefined()
  })
})
