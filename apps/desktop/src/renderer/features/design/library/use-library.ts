import { RegistryContext, useAtomRefresh, useAtomValue } from '@effect/atom-react'
import type { DesignLibraryView } from '@watchtower/shared/rpc/design'
import type { DesignScreen } from '@watchtower/shared/schemas/design'
import type {
  DesignComponentRef,
  DesignLibrary,
  DesignLibraryOperation,
} from '@watchtower/shared/schemas/design-library'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { useContext } from 'react'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { type Remote, remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { errorMessage } from '@/renderer/platform/lib/error-message.js'
import { reportCommandResult, reportOperation } from '@/renderer/platform/lib/error-toast.js'

import {
  applyLibraryAtom,
  changeTokensAtom,
  componentPageAtom,
  designLibraryAtom,
  outdatedCountAtom,
  outdatedScreensAtom,
  readComponentsAtom,
  updatedScreenAtom,
  updateScreensAtom,
} from '../design-atoms.js'
import type { Contents } from '../editor/component-revision.js'
import type { OutdatedScreen } from './outdated-screens.js'
import type { TokenChange } from './token-changes.js'

const changeTokensCommand = isolatedCommand(changeTokensAtom)

const messageOf = (cause: unknown): string => errorMessage(cause, 'Try again.')

/** Null after it showed why it failed. */
export async function changeTokens(
  registry: AtomRegistry,
  projectId: ProjectId,
  title: string,
  change: TokenChange,
): Promise<DesignLibrary | null> {
  let library: DesignLibrary | null = null
  const write = changeTokensCommand.run(registry, { projectId, change }).then(next => {
    library = next
  })
  await reportOperation(`design:tokens:${projectId}`, title, write, messageOf)
  return library
}

const readComponentsCommand = isolatedCommand(readComponentsAtom)
const applyLibraryCommand = isolatedCommand(applyLibraryAtom)

export const readComponents = (registry: AtomRegistry, refs: readonly DesignComponentRef[]): Promise<Contents> =>
  refs.length === 0 ? Promise.resolve(new Map()) : readComponentsCommand.run(registry, { refs })

/** Null after it showed why it failed. */
export async function applyLibrary(
  registry: AtomRegistry,
  projectId: ProjectId,
  title: string,
  operations: readonly DesignLibraryOperation[],
): Promise<DesignLibrary | null> {
  let library: DesignLibrary | null = null
  const write = applyLibraryCommand.run(registry, { projectId, operations }).then(next => {
    library = next
  })
  await reportOperation(`design:library:${projectId}`, title, write, messageOf)
  return library
}

export function useLibrary(projectId: ProjectId): Remote<DesignLibraryView> {
  return remoteOf(useAtomValue(designLibraryAtom(projectId)))
}

export const useRetryLibrary = (projectId: ProjectId): (() => void) => useAtomRefresh(designLibraryAtom(projectId))

export function useTokenChange(projectId: ProjectId): (title: string, change: TokenChange) => void {
  const registry = useContext(RegistryContext)
  return (title, change) => void changeTokens(registry, projectId, title, change)
}

/** Null while it is read. */
export const useComponentPage = (projectId: ProjectId, mark: string): string | null =>
  useAtomValue(componentPageAtom({ projectId, mark }))

export function useLibraryWrite(projectId: ProjectId): (title: string, operation: DesignLibraryOperation) => void {
  const registry = useContext(RegistryContext)
  return (title, operation) => void applyLibrary(registry, projectId, title, [operation])
}

export const useOutdatedCount = (projectId: ProjectId) => useAtomValue(outdatedCountAtom(projectId))

export const useOutdatedScreens = (projectId: ProjectId): Remote<readonly OutdatedScreen[]> =>
  remoteOf(useAtomValue(outdatedScreensAtom(projectId)))

export const useUpdatedScreen = (projectId: ProjectId, { id, version }: DesignScreen) =>
  remoteOf(useAtomValue(updatedScreenAtom({ projectId, screenId: id, version })))

const updateScreensCommand = isolatedCommand(updateScreensAtom)

export function useUpdateScreens() {
  const registry = useContext(RegistryContext)
  return {
    updating: useAtomValue(updateScreensCommand.inFlightAtom) > 0,
    /** Resolves to false after it showed what went wrong. */
    update: (library: DesignLibrary, screens: readonly OutdatedScreen[]) =>
      updateScreensCommand.run(registry, { library, screens }).then(
        failed =>
          reportCommandResult('design:update-screens', "Some screens weren't updated", {
            ok: failed === 0,
            message: `${failed} of ${screens.length} could not be written. Try again.`,
          }),
        (cause: unknown) =>
          reportCommandResult('design:update-screens', "The screens weren't updated", {
            ok: false,
            message: messageOf(cause),
          }),
      ),
  }
}
