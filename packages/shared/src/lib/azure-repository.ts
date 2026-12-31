export interface AzureRepository {
  readonly organization: string
  readonly project: string
  readonly repository: string
}

/** Reads the path of a web address on Azure DevOps Services, where the organization or the project can be implied. */
export function azureWebRepository(host: string, segments: readonly string[]): AzureRepository | null {
  const legacyOrganization = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(host)?.[1]
  if (!legacyOrganization && host !== 'dev.azure.com') return null
  const gitIndex = segments.indexOf('_git')
  if (gitIndex < 0 || gitIndex !== segments.length - 2) return null
  const repository = segments[gitIndex + 1]
  const before = segments.slice(0, gitIndex).filter(part => part.toLowerCase() !== 'defaultcollection')
  if (legacyOrganization) before.unshift(legacyOrganization)
  const [organization, project = repository] = before
  if (!organization || !project || !repository || before.length > 2) return null
  return { organization, project, repository }
}
