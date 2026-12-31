import { type RefObject, useState } from 'react'

import { machineStorageKey } from '@/renderer/platform/lib/window-machine.js'

import { type PromptStashEntry, readPromptStash, writePromptStash } from '../prompt/prompt-stash.js'
import type { PromptInputHandle } from '../prompt/WorkspacePromptEditor.js'
import type { PromptAttachments } from './composer-types.js'

const PROMPT_STASH_STORAGE_KEY = machineStorageKey('watchtower.workspace.prompt-stash.v1')
const PROMPT_STASH_LIMIT = 10

function readStashes(): readonly PromptStashEntry[] {
  try {
    return typeof localStorage === 'undefined' ? [] : readPromptStash(localStorage, PROMPT_STASH_STORAGE_KEY)
  } catch {
    return []
  }
}

/** False when storage refused them. */
function saveStashes(entries: readonly PromptStashEntry[]): boolean {
  try {
    writePromptStash(localStorage, PROMPT_STASH_STORAGE_KEY, entries)
    return true
  } catch {
    return false
  }
}

interface PromptStashInput {
  readonly value: string
  readonly attachments: PromptAttachments
  readonly inputRef: RefObject<PromptInputHandle | null>
  readonly working: boolean
  readonly onError: (message: string | null) => void
}

/** One shortcut (Ctrl+S): stashes a draft, or restores one when the draft is empty. */
export function usePromptStash({ value, attachments, inputRef, working, onError }: PromptStashInput) {
  const [stashes, setStashes] = useState(readStashes)
  const [open, setOpen] = useState(false)

  function restore(entry: PromptStashEntry): void {
    for (const attachment of entry.attachments) attachments.add(attachment)
    inputRef.current?.setValue(entry.value, entry.value.length)
    const remaining = stashes.filter(candidate => candidate.id !== entry.id)
    if (saveStashes(remaining)) setStashes(remaining)
    else onError('Could not update saved prompts.')
    setOpen(false)
  }

  function stashOrRestore(): void {
    if (working) return
    if (value.length > 0 || attachments.items.length > 0) {
      const entry: PromptStashEntry = {
        id: crypto.randomUUID(),
        value,
        attachments: [...attachments.items],
        createdAt: Date.now(),
      }
      const next = [...stashes, entry].slice(-PROMPT_STASH_LIMIT)
      if (!saveStashes(next)) {
        onError('Could not save this prompt.')
        return
      }
      attachments.clearCaptured(attachments.items)
      setStashes(next)
      inputRef.current?.setValue('', 0)
      onError(null)
      return
    }
    const [onlyStash] = stashes
    if (stashes.length === 1 && onlyStash) restore(onlyStash)
    else if (stashes.length > 1) setOpen(true)
  }

  return { stashes, open, setOpen, restore, stashOrRestore }
}
