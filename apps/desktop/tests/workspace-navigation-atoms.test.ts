import { conversationIdSchema, projectIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import { AtomRegistry } from 'effect/reactivity'
import * as Schema from 'effect/Schema'

import {
  selectChatOnMachineAtom,
  updateWorkspaceNavigationAtom,
  workspaceNavigationAtom,
} from '@/renderer/features/workspace/navigation/navigation-atoms.js'
import {
  defaultWorkspaceNavigationState,
  WORKSPACE_NAVIGATION_STORAGE_KEY,
} from '@/renderer/features/workspace/navigation/workspace-navigation.js'
import { type PersistedStorage, persistedStorageAtom } from '@/renderer/platform/atoms/persisted.js'

class MemoryStorage implements PersistedStorage {
  value: string | null = null
  reads = 0
  writes: Array<{ key: string; value: string }> = []

  getItem(): string | null {
    this.reads += 1
    return this.value
  }

  setItem(key: string, value: string): void {
    this.value = value
    this.writes.push({ key, value })
  }
}

const storedSelection = {
  projectId: Schema.decodeUnknownSync(projectIdSchema)('project-1'),
  taskId: Schema.decodeUnknownSync(taskIdSchema)('task-2'),
  conversationId: Schema.decodeUnknownSync(conversationIdSchema)('conversation-3'),
  navigationCollapsed: true,
}

const windowWith = (storage: MemoryStorage | null) =>
  AtomRegistry.make({ initialValues: [[persistedStorageAtom, storage]] })

describe('workspace navigation atoms', () => {
  it.effect('stores a chat of another machine without touching the selection of this one', () =>
    Effect.sync(() => {
      const storage = new MemoryStorage()
      const registry = windowWith(storage)
      const { projectId, taskId } = storedSelection
      expect(registry.get(workspaceNavigationAtom)).toEqual(defaultWorkspaceNavigationState)
      registry.set(selectChatOnMachineAtom, { machine: 'workstation', chat: { projectId, taskId } })
      expect(registry.get(workspaceNavigationAtom).taskId).toBeNull()
      expect(storage.writes.map(write => write.key)).toEqual([`${WORKSPACE_NAVIGATION_STORAGE_KEY}:workstation`])
      expect(JSON.parse(storage.writes[0]?.value ?? 'null')).toMatchObject({ projectId, taskId })
    }),
  )

  it.effect('reads the saved selection on first use and persists subsequent updates', () =>
    Effect.sync(() => {
      const storage = new MemoryStorage()
      storage.value = JSON.stringify(storedSelection)
      const registry = windowWith(storage)

      expect(registry.get(workspaceNavigationAtom)).toEqual(storedSelection)
      expect(registry.get(workspaceNavigationAtom)).toEqual(storedSelection)
      expect(storage.reads).toBe(1)

      registry.set(updateWorkspaceNavigationAtom, { taskId: null, conversationId: null })
      expect(registry.get(workspaceNavigationAtom)).toEqual({ ...storedSelection, taskId: null, conversationId: null })
      expect(storage.writes.map(write => write.key)).toEqual([WORKSPACE_NAVIGATION_STORAGE_KEY])
      expect(JSON.parse(storage.writes[0]?.value ?? 'null')).toEqual({
        ...storedSelection,
        taskId: null,
        conversationId: null,
      })
    }),
  )

  it.effect('uses a safe default for malformed, invalid or missing storage', () =>
    Effect.sync(() => {
      const malformed = new MemoryStorage()
      malformed.value = '{'
      const partial = new MemoryStorage()
      partial.value = JSON.stringify({ taskId: 'task-1' })

      expect(windowWith(malformed).get(workspaceNavigationAtom)).toEqual(defaultWorkspaceNavigationState)
      expect(windowWith(partial).get(workspaceNavigationAtom)).toEqual(defaultWorkspaceNavigationState)
      const noStorage = windowWith(null)
      expect(noStorage.get(workspaceNavigationAtom)).toEqual(defaultWorkspaceNavigationState)
      noStorage.set(updateWorkspaceNavigationAtom, { navigationCollapsed: true })
      expect(noStorage.get(workspaceNavigationAtom).navigationCollapsed).toBe(true)
    }),
  )

  it.effect('keeps navigation isolated by window registry', () =>
    Effect.sync(() => {
      const firstStorage = new MemoryStorage()
      const secondStorage = new MemoryStorage()
      firstStorage.value = JSON.stringify(storedSelection)
      const first = windowWith(firstStorage)
      const second = windowWith(secondStorage)

      first.set(updateWorkspaceNavigationAtom, { taskId: null })

      expect(first.get(workspaceNavigationAtom).taskId).toBeNull()
      expect(second.get(workspaceNavigationAtom)).toEqual(defaultWorkspaceNavigationState)
      expect(secondStorage.writes).toEqual([])
    }),
  )
})
