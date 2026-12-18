const ACP_REGISTRY_ICON_ORIGIN = 'https://cdn.agentclientprotocol.com'
const ACP_REGISTRY_AGENT_ID = /^[a-z0-9][a-z0-9._-]*$/

/**
 * An ACP Registry icon URL, or null. Only credential-free https URLs on the registry's own CDN (default port) are
 * allowed; anything else, including look-alike hosts and plain http, is rejected so a registry entry can never make
 * the renderer load an image from another origin.
 */
export function resolveAcpRegistryIconUrl(value: string | null | undefined): string | null {
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const allowed =
    url.protocol === 'https:' &&
    url.origin === ACP_REGISTRY_ICON_ORIGIN &&
    url.username === '' &&
    url.password === '' &&
    url.port === ''
  return allowed ? url.href : null
}

/** The registry's icon for an agent id (its published location on the CDN), or null for an invalid id. */
export function acpRegistryIconUrlForAgent(agentId: string | null | undefined): string | null {
  if (!agentId || !ACP_REGISTRY_AGENT_ID.test(agentId)) return null
  return resolveAcpRegistryIconUrl(`${ACP_REGISTRY_ICON_ORIGIN}/registry/v1/latest/${agentId}.svg`)
}
