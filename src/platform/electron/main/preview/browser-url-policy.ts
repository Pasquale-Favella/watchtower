/** Loopback hosts a local development server answers on. */
export function isLoopbackUrl(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host)
}

export function urlOrigin(url: string): string | null {
  try {
    const origin = new URL(url).origin
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

/**
 * An agent addresses a page only on a loopback host or on an origin the user opened in the same chat's browser.
 * Links the page follows are the page's own navigation and stay under the HTTP(S) policy alone.
 */
export function agentMayOpen(url: string, userOrigins: ReadonlySet<string>): boolean {
  if (isLoopbackUrl(url)) return true
  const origin = urlOrigin(url)
  return origin !== null && userOrigins.has(origin)
}
