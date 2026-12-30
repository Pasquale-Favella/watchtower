import type { DraftTerminalTarget } from '@watchtower/shared/schemas/terminal'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { useEffect, useEffectEvent, useMemo, useState } from 'react'

import { machineStorageKey } from '@/renderer/platform/lib/window-machine.js'

const DRAFT_CONTEXTS = machineStorageKey('watchtower.workspace.draft-panel-contexts.v1')
const TASK_RESOURCES = machineStorageKey('watchtower.workspace.task-panel-resources.v1')
const mapSchema = Schema.Record(Schema.String, Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)))
const decodeMap = Schema.decodeUnknownOption(mapSchema)

interface DraftPanelContext {
  readonly target: DraftTerminalTarget
  readonly key: string
}

function readMap(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return {}
    return Option.getOrElse(decodeMap(JSON.parse(raw)), () => ({}))
  } catch {
    return {}
  }
}

function writeMap(key: string, values: Record<string, string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(Object.entries(values).slice(-200))))
  } catch {
    /* Interaction remains available without storage. */
  }
}

export function useDraftPanelContext(projectId: ProjectId | null, enabled = true): DraftPanelContext {
  const [saved] = useState(() => readMap(DRAFT_CONTEXTS))
  const [fallback] = useState(() => crypto.randomUUID())
  const draftId = saved[projectId ?? 'scratch'] ?? fallback
  const persist = useEffectEvent((key: string, id: string) => {
    if (enabled) writeMap(DRAFT_CONTEXTS, { ...readMap(DRAFT_CONTEXTS), [key]: id })
  })
  const storageKey = projectId ?? 'scratch'
  useEffect(() => {
    persist(storageKey, draftId)
  }, [enabled, storageKey, draftId])
  return useMemo(
    () => ({ target: { kind: 'draft', draftId, projectId }, key: `draft:${projectId ?? 'scratch'}:${draftId}` }),
    [projectId, draftId],
  )
}

/** Browser resources keep their owner when an unsent draft becomes a Task. */
export function transferDraftPanelContext(target: DraftTerminalTarget, ownerKey: string, taskId: TaskId): void {
  writeMap(TASK_RESOURCES, { ...readMap(TASK_RESOURCES), [taskId]: ownerKey })
  writeMap(DRAFT_CONTEXTS, { ...readMap(DRAFT_CONTEXTS), [target.projectId ?? 'scratch']: crypto.randomUUID() })
}

export function useTaskPanelResourceKey(taskId: TaskId): string {
  const [saved] = useState(() => readMap(TASK_RESOURCES))
  return saved[taskId] ?? taskId
}
