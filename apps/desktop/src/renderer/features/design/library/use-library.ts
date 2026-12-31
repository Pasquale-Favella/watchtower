import { RegistryContext, useAtom, useAtomRefresh, useAtomValue } from '@effect/atom-react'
import type { DesignLibraryView } from '@watchtower/shared/rpc/design'
import type { DesignScreen } from '@watchtower/shared/schemas/design'
import type {
  DesignComponentRef,
  DesignLibrary,
  DesignLibraryOperation,
  DesignTokenSet,
} from '@watchtower/shared/schemas/design-library'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Atom from 'effect/reactivity/Atom'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { useContext, useEffect } from 'react'
import { toast } from 'sonner'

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
  reviewingAtom,
  screensLeftAtom,
  tokenHistoryAtom,
  updatedScreenAtom,
  updateScreensAtom,
} from '../design-atoms.js'
import type { Contents } from '../editor/component-revision.js'
import { onHistoryKey } from '../editor/history-key.js'
import type { OutdatedScreen } from './outdated-screens.js'
import type { TokenChange } from './token-changes.js'

const changeTokensCommand = isolatedCommand(changeTokensAtom)

const messageOf = (cause: unknown): string => errorMessage(cause, 'Try again.')

const STEPS_MAX = 100

async function writeTokens(registry: AtomRegistry, projectId: ProjectId, title: string, change: TokenChange) {
  let written: { readonly before: DesignTokenSet; readonly library: DesignLibrary } | null = null
  const write = changeTokensCommand.run(registry, { projectId, change }).then(next => {
    written = next
  })
  await reportOperation(`design:tokens:${projectId}`, title, write, messageOf)
  return written as { readonly before: DesignTokenSet; readonly library: DesignLibrary } | null
}

const turns = new Map<ProjectId, Promise<unknown>>()

/** Runs after what was asked before, because each step starts from what the last one left. */
function inTurn<Value>(projectId: ProjectId, task: () => Promise<Value>): Promise<Value> {
  const turn = (turns.get(projectId) ?? Promise.resolve()).then(task, task)
  turns.set(projectId, turn)
  return turn
}

/** Null after it showed why it failed. */
export const changeTokens = (
  registry: AtomRegistry,
  projectId: ProjectId,
  title: string,
  change: TokenChange,
): Promise<DesignLibrary | null> => inTurn(projectId, () => changeNow(registry, projectId, title, change))

async function changeNow(registry: AtomRegistry, projectId: ProjectId, title: string, change: TokenChange) {
  const written = await writeTokens(registry, projectId, title, change)
  if (!written) return null
  const step = { before: written.before, after: written.library.tokens }
  registry.update(tokenHistoryAtom(projectId), ({ undo }) => ({ undo: [...undo, step].slice(-STEPS_MAX), redo: [] }))
  return written.library
}

const isSameSet = (first: DesignTokenSet, second: DesignTokenSet): boolean =>
  JSON.stringify(first) === JSON.stringify(second)

/** Takes back the last change to the tokens, or makes it again. Leaves alone what someone else changed meanwhile. */
export const travelTokens = (registry: AtomRegistry, projectId: ProjectId, direction: 'undo' | 'redo'): Promise<void> =>
  inTurn(projectId, () => travelNow(registry, projectId, direction))

async function travelNow(registry: AtomRegistry, projectId: ProjectId, direction: 'undo' | 'redo') {
  const history = tokenHistoryAtom(projectId)
  const step = registry.get(history)[direction].at(-1)
  if (!step) return
  const [from, to] = direction === 'undo' ? [step.after, step.before] : [step.before, step.after]
  let isStale = false
  const written = await writeTokens(registry, projectId, `Couldn't ${direction} the change`, set => {
    isStale = !isSameSet(set, from)
    return isStale ? set : to
  })
  if (!written) return
  if (isStale) {
    registry.set(history, { undo: [], redo: [] })
    toast.info('The tokens changed meanwhile', {
      id: 'design:token-step',
      description: 'They stay as they are.',
      action: undefined,
    })
    return
  }
  registry.update(history, ({ undo, redo }) =>
    direction === 'undo'
      ? { undo: undo.filter(item => item !== step), redo: [...redo, step] }
      : { undo: [...undo, step], redo: redo.filter(item => item !== step) },
  )
}

const readComponentsCommand = isolatedCommand(readComponentsAtom)
const applyLibraryCommand = isolatedCommand(applyLibraryAtom)

/** With the newest revisions when `library` is given. Null after it showed why it failed. */
export async function readComponents(
  registry: AtomRegistry,
  refs: readonly DesignComponentRef[],
  library?: DesignLibrary,
): Promise<Contents | null> {
  let contents: Contents | null = null
  const read = readComponentsCommand.run(registry, { refs, ...(library ? { library } : {}) }).then(found => {
    contents = found
  })
  await reportOperation('design:component', "Couldn't read the component", read, messageOf)
  return contents
}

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

export function useTokenChange(projectId: ProjectId) {
  const registry = useContext(RegistryContext)
  return {
    change: (title: string, change: TokenChange) => changeTokens(registry, projectId, title, change),
    /** Offers to take the change back, for one that takes something away. */
    remove: async (what: string, change: TokenChange, description: string) => {
      if (!(await changeTokens(registry, projectId, `Couldn't delete ${what}`, change))) return
      const step = registry.get(tokenHistoryAtom(projectId)).undo.at(-1)
      toast(`Deleted ${what}`, {
        id: 'design:token-step',
        description,
        action: {
          label: 'Undo',
          onClick: () => {
            if (registry.get(tokenHistoryAtom(projectId)).undo.at(-1) === step)
              void travelTokens(registry, projectId, 'undo')
          },
        },
      })
    },
  }
}

/** Undo and redo for the tokens, wherever the focus is while the library shows. */
export function useTokenHistoryKeys(projectId: ProjectId): void {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A dialog keeps the focus, and its own fields have a history of their own.
      if (event.defaultPrevented || (event.target as Element).closest('[role="dialog"], [role="alertdialog"]')) return
      const isHandled = onHistoryKey(event, {
        undo: () => void travelTokens(registry, projectId, 'undo'),
        redo: () => void travelTokens(registry, projectId, 'redo'),
      })
      if (isHandled) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [registry, projectId])
}

const noPageAtom = Atom.make<string | null>(null)

/** Null while it is read, and without a mark. */
export const useComponentPage = (projectId: ProjectId, mark: string | null): string | null =>
  useAtomValue(mark === null ? noPageAtom : componentPageAtom({ projectId, mark }))

export function useLibraryWrite(projectId: ProjectId) {
  const registry = useContext(RegistryContext)
  return (title: string, operation: DesignLibraryOperation) => applyLibrary(registry, projectId, title, [operation])
}

/** Whether the difference that an update would make shows. */
export const useReviewing = () => useAtom(reviewingAtom)

export const useOutdatedCount = (projectId: ProjectId) => useAtomValue(outdatedCountAtom(projectId))

export const useOutdatedScreens = (projectId: ProjectId): Remote<readonly OutdatedScreen[]> =>
  remoteOf(useAtomValue(outdatedScreensAtom(projectId)))

export const useUpdatedScreen = (projectId: ProjectId, { id, version }: DesignScreen) =>
  remoteOf(useAtomValue(updatedScreenAtom({ projectId, screenId: id, version })))

const updateScreensCommand = isolatedCommand(updateScreensAtom)

export function useUpdateScreens() {
  const registry = useContext(RegistryContext)
  return {
    /** How many screens are still to be written. Null when no update runs. */
    left: useAtomValue(screensLeftAtom),
    /** Resolves to false after it showed what went wrong. */
    update: async (library: DesignLibrary, screens: readonly OutdatedScreen[]) => {
      registry.set(screensLeftAtom, screens.length)
      const onDone = () => registry.update(screensLeftAtom, left => (left === null ? null : left - 1))
      const result = await updateScreensCommand.run(registry, { library, screens, onDone }).then(
        failed => ({ failed, message: `${failed} of ${screens.length} could not be written. Try again.` }),
        (cause: unknown) => ({ failed: screens.length, message: messageOf(cause) }),
      )
      registry.set(screensLeftAtom, null)
      return reportCommandResult('design:update-screens', "Some screens weren't updated", {
        ok: result.failed === 0,
        message: result.message,
      })
    },
  }
}
