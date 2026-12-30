import { RegistryContext, useAtom, useAtomValue } from '@effect/atom-react'
import type { DesignList, DesignView } from '@watchtower/shared/rpc/design'
import type { DesignId, DesignOperation, DesignScreenId, DesignScreenVersion } from '@watchtower/shared/schemas/design'
import type { Project, ProjectId } from '@watchtower/shared/schemas/workspace'
import { useContext, useEffect } from 'react'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { pinWindowAtom, type Remote, remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { reportOperation } from '@/renderer/platform/lib/error-toast.js'

import {
  applyDesignAtom,
  createDesignAtom,
  deleteDesignAtom,
  designAtom,
  designChangesAtom,
  designListAtom,
  designProjectsAtom,
  noDesignAtom,
  noDesignListAtom,
  screenVersionsAtom,
} from './design-atoms.js'
import { type DesignNavigation, designNavigationAtom } from './design-navigation-atoms.js'

function useDesignChanges(): void {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, designChangesAtom)
  }, [registry])
}

export function useDesignNavigation() {
  const [navigation, setNavigation] = useAtom(designNavigationAtom)
  return {
    navigation,
    openLibrary: (projectId: ProjectId) => setNavigation({ projectId, designId: null, pageId: null }),
    openDesign: (projectId: ProjectId, designId: DesignId) => setNavigation({ projectId, designId, pageId: null }),
    openPage: (pageId: DesignNavigation['pageId']) => setNavigation({ ...navigation, pageId }),
  }
}

export function useDesignProjects(): Remote<readonly Project[]> {
  return remoteOf(useAtomValue(designProjectsAtom))
}

export function useDesignList(projectId: ProjectId | null): Remote<DesignList> {
  useDesignChanges()
  return remoteOf(useAtomValue(projectId === null ? noDesignListAtom : designListAtom(projectId)))
}

export function useDesign(designId: DesignId | null): Remote<DesignView> {
  useDesignChanges()
  return remoteOf(useAtomValue(designId === null ? noDesignAtom : designAtom(designId)))
}

export function useScreenVersions(
  designId: DesignId,
  screenId: DesignScreenId,
): Remote<readonly DesignScreenVersion[]> {
  return remoteOf(useAtomValue(screenVersionsAtom({ designId, screenId })))
}

const createDesign = isolatedCommand(createDesignAtom)
const applyDesign = isolatedCommand(applyDesignAtom)
const deleteDesign = isolatedCommand(deleteDesignAtom)

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : 'Try again.')

/** Each resolves to false after it showed why it failed. */
export function useDesignCommands() {
  const registry = useContext(RegistryContext)
  const { openDesign, openLibrary } = useDesignNavigation()
  return {
    create: (projectId: ProjectId) =>
      reportOperation(
        `design:create:${projectId}`,
        "Couldn't create the design",
        createDesign
          .run(registry, { projectId, name: 'Untitled design' })
          .then(({ design }) => openDesign(projectId, design.id)),
        messageOf,
      ),
    apply: (designId: DesignId, title: string, operations: readonly DesignOperation[]) =>
      reportOperation(
        `design:apply:${designId}`,
        title,
        applyDesign.run(registry, { designId, operations }),
        messageOf,
      ),
    remove: (projectId: ProjectId, designId: DesignId) =>
      reportOperation(
        `design:delete:${designId}`,
        "Couldn't delete the design",
        deleteDesign.run(registry, { designId }).then(() => openLibrary(projectId)),
        messageOf,
      ),
  }
}
