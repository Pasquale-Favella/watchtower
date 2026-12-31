import { RegistryContext, useAtomRefresh, useAtomValue } from '@effect/atom-react'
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
import { reportOperation } from '@/renderer/platform/lib/error-toast.js'

import {
  applyLibraryAtom,
  changeTokensAtom,
  componentPageAtom,
  designLibraryAtom,
  readComponentsAtom,
} from '../design-atoms.js'
import type { Contents } from '../editor/component-revision.js'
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

export function useLibrary(projectId: ProjectId): Remote<DesignLibrary> {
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
