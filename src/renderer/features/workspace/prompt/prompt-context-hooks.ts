import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Schema from 'effect/Schema'
import { useContext, useEffect } from 'react'

import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { type PromptAttachment, promptAttachmentsSchema } from '@/shared/schemas/prompt-context.js'

import { workspaceQueryKey, type WorkspaceRequest } from '../lib.js'
import {
  attachAtom,
  idlePromptContextSearchAtom,
  importAtom,
  previewAtom,
  promptAttachmentEntriesAtom,
  promptContextSearchAtom,
  resolveReferenceAtom,
  retainedPromptAttachments,
} from './prompt-context-atoms.js'

const decodeUnknownSyncPromptAttachments = Schema.decodeUnknownSync(promptAttachmentsSchema)

/** Searches prompt context for `request`; a new request reads as loading until its own results arrive. */
export function usePromptContextSearch(request: WorkspaceRequest<'workspace:searchPromptContext'> | null) {
  const result = useAtomValue(
    request === null ? idlePromptContextSearchAtom : promptContextSearchAtom(workspaceQueryKey(request)),
  )
  return remoteOf(result)
}

export function usePromptAttachmentPreview() {
  const registry = useContext(RegistryContext)
  const preview = useAtomSet(previewAtom, { mode: 'promise' })
  useEffect(() => {
    const unmount = registry.mount(previewAtom)
    return unmount
  }, [registry])
  return preview
}

export function useResolvePromptReference() {
  const registry = useContext(RegistryContext)
  const resolve = useAtomSet(resolveReferenceAtom, { mode: 'promise' })
  useEffect(() => {
    const unmount = registry.mount(resolveReferenceAtom)
    return unmount
  }, [registry])
  return resolve
}

export function usePromptAttachments(draftKey: string) {
  const registry = useContext(RegistryContext)
  const entries = useAtomValue(promptAttachmentEntriesAtom)
  const importFile = useAtomSet(importAtom, { mode: 'promise' })
  const attach = useAtomSet(attachAtom, { mode: 'promise' })
  const preview = useAtomSet(previewAtom, { mode: 'promise' })
  useEffect(() => {
    const unmountImport = registry.mount(importAtom)
    const unmountAttach = registry.mount(attachAtom)
    const unmountPreview = registry.mount(previewAtom)
    return () => {
      unmountImport()
      unmountAttach()
      unmountPreview()
    }
  }, [registry])

  function write(key: string, items: readonly PromptAttachment[]): void {
    const checked = decodeUnknownSyncPromptAttachments(items)
    registry.set(
      promptAttachmentEntriesAtom,
      retainedPromptAttachments({
        ...registry.get(promptAttachmentEntriesAtom),
        [key]: { items: checked, updatedAt: Date.now() },
      }),
    )
  }
  function add(item: PromptAttachment): void {
    const current = registry.get(promptAttachmentEntriesAtom)[draftKey]?.items ?? []
    if (current.some(existing => existing.id === item.id)) return
    write(draftKey, [...current, item])
  }
  function clearCaptured(key: string, captured: readonly PromptAttachment[]): void {
    const ids = new Set(captured.map(item => item.id))
    write(
      key,
      (registry.get(promptAttachmentEntriesAtom)[key]?.items ?? []).filter(item => !ids.has(item.id)),
    )
  }
  return {
    items: entries[draftKey]?.items ?? [],
    add,
    remove: (id: string) =>
      write(
        draftKey,
        (registry.get(promptAttachmentEntriesAtom)[draftKey]?.items ?? []).filter(item => item.id !== id),
      ),
    clearCaptured: (items: readonly PromptAttachment[]) => clearCaptured(draftKey, items),
    copyTo: (key: string, items: readonly PromptAttachment[]) => write(key, items),
    clearIn: clearCaptured,
    importFile,
    attach,
    preview,
  }
}
