import type { WorkspacePreviewRef, WorkspacePreviewState } from '@watchtower/shared/schemas/workspace-preview'

export type WorkspacePreviewEvent = WorkspacePreviewState | { readonly _tag: 'failed'; readonly message: string }
export type WorkspacePreviewListener = (event: WorkspacePreviewEvent) => void

function key(ref: WorkspacePreviewRef): string {
  return JSON.stringify([ref.ownerKey, ref.tabId])
}

/**
 * Fans a tab's preview events out to its views. A tab's session outlives any one view, so a view that mounts after
 * the session published (a remount, a second panel) starts from the latest state instead of waiting for a change.
 */
export function createPreviewEventHub() {
  const listeners = new Map<string, Set<WorkspacePreviewListener>>()
  const latest = new Map<string, WorkspacePreviewState>()
  return {
    publish(ref: WorkspacePreviewRef, event: WorkspacePreviewEvent): void {
      const identity = key(ref)
      if (!('_tag' in event)) latest.set(identity, event)
      for (const listener of [...(listeners.get(identity) ?? [])]) listener(event)
    },
    subscribe(ref: WorkspacePreviewRef, listener: WorkspacePreviewListener): () => void {
      const identity = key(ref)
      const group = listeners.get(identity) ?? new Set<WorkspacePreviewListener>()
      group.add(listener)
      listeners.set(identity, group)
      const current = latest.get(identity)
      if (current) listener(current)
      return () => {
        group.delete(listener)
        if (group.size === 0) listeners.delete(identity)
      }
    },
  }
}
