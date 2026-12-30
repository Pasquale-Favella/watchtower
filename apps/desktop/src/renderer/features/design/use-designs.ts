import { RegistryContext, useAtom, useAtomValue } from '@effect/atom-react'
import { DESIGN_DRAW_FIRST_MAX, type DesignList, DesignRpcError, type DesignView } from '@watchtower/shared/rpc/design'
import type {
  DesignId,
  DesignOperation,
  DesignPageId,
  DesignScreenId,
  DesignScreenVersion,
} from '@watchtower/shared/schemas/design'
import type { Project, ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useCallback, useContext, useEffect } from 'react'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import {
  pinWindowAtom,
  type Remote,
  type RemoteError,
  remoteErrorOf,
  remoteOf,
  remoteOfWith,
} from '@/renderer/platform/hooks/use-remote-query.js'
import { errorMessage } from '@/renderer/platform/lib/error-message.js'
import { reportOperation } from '@/renderer/platform/lib/error-toast.js'

import {
  applyDesignAtom,
  createDesignAtom,
  deleteDesignAtom,
  designAtom,
  designChangesAtom,
  designListAtom,
  designProjectsAtom,
  drawFirstAtom,
  screenVersionsAtom,
} from './design-atoms.js'
import { designNavigationAtom } from './design-navigation-atoms.js'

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
    /** Does nothing when the user moved to another design meanwhile. */
    openPage: (designId: DesignId, pageId: DesignPageId) =>
      setNavigation(current => (current.designId === designId ? { ...current, pageId } : current)),
  }
}

export function useDesignProjects(): Remote<readonly Project[]> {
  return remoteOf(useAtomValue(designProjectsAtom))
}

export function useDesignList(projectId: ProjectId): Remote<DesignList> {
  useDesignChanges()
  return remoteOf(useAtomValue(designListAtom(projectId)))
}

interface DesignReadError extends RemoteError {
  /** The design was deleted. */
  readonly gone: boolean
}

export function useDesign(designId: DesignId): Remote<DesignView, DesignReadError> {
  useDesignChanges()
  return remoteOfWith(useAtomValue(designAtom(designId)), failure => {
    const error = Option.getOrNull(AsyncResult.error(failure))
    return { ...remoteErrorOf(error), gone: error instanceof DesignRpcError && error.code === 'not-found' }
  })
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
const drawFirst = isolatedCommand(drawFirstAtom)

/** Asks for the images of these screens before the others. A lost request only means a later image. */
export function useDrawFirst(designId: DesignId): (screenIds: readonly DesignScreenId[]) => void {
  const registry = useContext(RegistryContext)
  return useCallback(
    screenIds => {
      drawFirst.run(registry, { designId, screenIds: screenIds.slice(0, DESIGN_DRAW_FIRST_MAX) }).catch(() => undefined)
    },
    [registry, designId],
  )
}

const messageOf = (cause: unknown): string => errorMessage(cause, 'Try again.')

/** Each command resolves to false after it showed why it failed. */
export function useDesignCommands() {
  const registry = useContext(RegistryContext)
  const creating = useAtomValue(createDesign.inFlightAtom) > 0
  const applying = useAtomValue(applyDesign.inFlightAtom) > 0
  const [, setNavigation] = useAtom(designNavigationAtom)
  return {
    creating,
    applying,
    create: (projectId: ProjectId) => {
      const before = registry.get(designNavigationAtom)
      return reportOperation(
        `design:create:${projectId}`,
        "Couldn't create the design",
        createDesign
          .run(registry, { projectId, name: 'Untitled design' })
          .then(({ design }) =>
            setNavigation(current =>
              current.projectId === before.projectId && current.designId === before.designId
                ? { projectId, designId: design.id, pageId: null }
                : current,
            ),
          ),
        messageOf,
      )
    },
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
        deleteDesign
          .run(registry, { designId })
          .then(() =>
            setNavigation(current =>
              current.designId === designId ? { projectId, designId: null, pageId: null } : current,
            ),
          ),
        messageOf,
      ),
  }
}
