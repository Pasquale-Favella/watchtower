import { useRef, useState } from 'react'

import { useCreateTask, useCreateWorktree, useStartRun } from '../hooks.js'
import { useEnsureCoachProject, useEnsureScratchProject } from '../new-chat/new-chat-hooks.js'
import { useTerminalAdoption } from '../terminal/use-terminal-adoption.js'
import { usePendingStart } from '../pending-start/use-pending-start.js'
import { type CreationIntent, type NewChatCreationDeps, runNewChatCreation } from './new-chat-creation.js'

type NewChatCreationInput = Pick<
  NewChatCreationDeps,
  'attachments' | 'reviewComments' | 'resources' | 'draftRef' | 'draft' | 'currentProject' | 'onStarted'
> & {
  /** A Coach chat: created in the Coach Project, with no panels to hand over, and told when its start is in flight. */
  readonly coach: { readonly onStartingChange: (starting: boolean) => void } | undefined
}

/**
 * A new chat's first send. One creation runs at a time: `creating` until its Task exists, then `starting` until its
 * first Run is admitted. A failed creation keeps its `intent` for `retry`, which reuses the same command ids.
 */
export function useNewChatCreation({ coach, ...input }: NewChatCreationInput) {
  const [intent, setIntent] = useState<CreationIntent | null>(null)
  const [creating, setCreating] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const creationLock = useRef(false)
  const ensureScratch = useEnsureScratchProject()
  const ensureCoach = useEnsureCoachProject()
  const createTask = useCreateTask()
  const createWorktree = useCreateWorktree()
  const startRun = useStartRun()
  const pendingStarts = usePendingStart()
  const terminalAdoption = useTerminalAdoption()

  function createAndStart(creation: CreationIntent): void {
    if (creationLock.current || creating || starting) return
    creationLock.current = true
    coach?.onStartingChange(true)
    setIntent(creation)
    setCreating(true)
    setError(null)
    void runNewChatCreation(creation, {
      ...input,
      ensureProject: (coach ? ensureCoach : ensureScratch).execute,
      createWorktree: createWorktree.execute,
      createTask: createTask.execute,
      startRun: startRun.execute,
      bindPanels: !coach,
      terminalAdoption,
      pendingStarts,
      onCreated: () => {
        setCreating(false)
        creationLock.current = false
      },
      onStarting: setStarting,
      setError,
    }).finally(() => coach?.onStartingChange(false))
  }

  function retry(): void {
    if (intent) createAndStart(intent)
  }

  return { intent, creating, starting, error, createAndStart, retry }
}
