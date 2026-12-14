import * as Schema from 'effect/Schema'
import { type RefObject, useRef, useState } from 'react'

import {
  PROMPT_ATTACHMENT_MAX_BYTES,
  PROMPT_ATTACHMENT_MAX_COUNT,
  type PromptAttachment,
  promptAttachmentSchema,
} from '@/shared/schemas/prompt-context.js'
import type { ProjectId, WorkspaceCheckoutId } from '@/shared/schemas/workspace.js'

import { attachmentPromptToken, promptPasteUsesAttachment } from '../prompt/prompt-editor.js'
import type { PromptInputHandle } from '../prompt/WorkspacePromptEditor.js'
import { errorMessage } from './composer-errors.js'
import type { PromptAttachments } from './composer-types.js'

const decodeUnknownOptionPromptAttachment = Schema.decodeUnknownOption(promptAttachmentSchema)

/** Where attached files and references are read from. */
export interface PromptIntakeScope {
  readonly projectId: ProjectId | null
  readonly checkoutId?: WorkspaceCheckoutId | '' | undefined
}

interface PromptIntakeContext {
  readonly attachments: PromptAttachments
  readonly inputRef: RefObject<PromptInputHandle | null>
  readonly value: string
  readonly maxLength: number
  readonly scope: PromptIntakeScope
}

const PLAIN_PASTE_WINDOW_MS = 750

function fileData(file: globalThis.File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`))
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.readAsDataURL(file)
  })
}

function clipboardFileReferences(html: string): string[] {
  if (!html) return []
  const document = new DOMParser().parseFromString(html, 'text/html')
  return [
    ...new Set(
      Array.from(document.querySelectorAll('[data-composer-mention]'))
        .map(node => node.getAttribute('path'))
        .filter((path): path is string => Boolean(path)),
    ),
  ]
}

function clipboardAttachmentRecords(html: string): PromptAttachment[] {
  if (!html) return []
  const document = new DOMParser().parseFromString(html, 'text/html')
  const records: PromptAttachment[] = []
  for (const node of document.querySelectorAll('[data-prompt-attachment]')) {
    try {
      const parsed: unknown = JSON.parse(node.getAttribute('data-prompt-attachment') ?? '')
      const decoded = decodeUnknownOptionPromptAttachment(parsed)
      if (decoded._tag === 'Some') records.push(decoded.value)
    } catch {
      /* Ignore malformed metadata and keep the copied Markdown text. */
    }
  }
  return records
}

function scopeRequest(scope: PromptIntakeScope) {
  return {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.checkoutId ? { checkoutId: scope.checkoutId } : {}),
  }
}

/** Imports files as attachments and inserts one chip per file at the caret. Throws the first limit it breaks. */
async function importFiles(files: readonly globalThis.File[], context: PromptIntakeContext): Promise<void> {
  const { attachments, inputRef, maxLength } = context
  let count = attachments.items.length
  let bytes = attachments.items.reduce((sum, item) => sum + item.size, 0)
  for (const file of files) {
    if (count >= PROMPT_ATTACHMENT_MAX_COUNT) throw new Error('You can attach up to 8 files per message.')
    if (bytes + file.size > PROMPT_ATTACHMENT_MAX_BYTES)
      throw new Error('Attachments can total up to 4 MiB per message.')
    const item = await attachments.importFile({ name: file.name, mediaType: file.type, data: await fileData(file) })
    const currentValue = inputRef.current?.getValue() ?? context.value
    const selection = inputRef.current?.getSelection() ?? { start: currentValue.length, end: currentValue.length }
    const separator = selection.start > 0 && !/\s/.test(currentValue[selection.start - 1] ?? '') ? ' ' : ''
    const token = `${separator}${attachmentPromptToken(item)}`
    const nextValue = currentValue.slice(0, selection.start) + token + currentValue.slice(selection.end)
    if (nextValue.length > maxLength)
      throw new Error('The prompt has no room for an attachment chip. Shorten the prompt and attach it again.')
    attachments.add(item)
    inputRef.current?.setValue(nextValue, selection.start + token.length)
    bytes += item.size
    count++
  }
}

/** Re-attaches the context records and file references of copied composer content. */
async function restoreContext(
  records: readonly PromptAttachment[],
  paths: readonly string[],
  context: PromptIntakeContext,
): Promise<void> {
  const { attachments } = context
  const attachedPaths = new Set(attachments.items.filter(item => item.source === 'reference').map(item => item.name))
  const existingIds = new Set(attachments.items.map(item => item.id))
  let count = attachments.items.length
  for (const record of records) {
    if (existingIds.has(record.id)) continue
    if (count >= PROMPT_ATTACHMENT_MAX_COUNT) throw new Error('You can attach up to 8 files per message.')
    await attachments.preview(record)
    attachments.add(record)
    existingIds.add(record.id)
    if (record.source === 'reference') attachedPaths.add(record.name)
    count += 1
  }
  for (const path of paths) {
    if (attachedPaths.has(path)) continue
    if (count >= PROMPT_ATTACHMENT_MAX_COUNT) throw new Error('You can attach up to 8 files per message.')
    const attachment = await attachments.attach({ ...scopeRequest(context.scope), path, kind: 'file' })
    attachments.add(attachment)
    attachedPaths.add(path)
    count += 1
  }
}

interface PromptIntakeInput extends PromptIntakeContext {
  readonly hideFileMentions: boolean
  readonly onError: (message: string | null) => void
}

/**
 * Context intake for the composer: dropped, picked and pasted files, copied composer content, and slow reference
 * reads. `working` is true while any of them runs; the send key waits for it, since a send captures the prompt.
 */
export function usePromptIntake(input: PromptIntakeInput) {
  const { inputRef, hideFileMentions, onError } = input
  const [working, setWorking] = useState(false)
  const intakeLock = useRef(false)
  const forcePlainPaste = useRef(false)

  /** Runs one context read, showing `working` until it settles; a failure shows its message, else `fallback`. */
  function run(work: () => Promise<void>, fallback: string): Promise<void> {
    setWorking(true)
    onError(null)
    return work()
      .catch(cause => onError(errorMessage(cause, fallback)))
      .finally(() => setWorking(false))
  }

  /** Like `run`, but one at a time: a second intake while one runs is dropped. */
  function runExclusive(work: () => Promise<void>, fallback: string, focusAfter: boolean): Promise<void> {
    if (intakeLock.current) return Promise.resolve()
    intakeLock.current = true
    return run(work, fallback).finally(() => {
      intakeLock.current = false
      if (focusAfter) inputRef.current?.focus()
    })
  }

  function intake(files: readonly globalThis.File[]): Promise<void> {
    if (!files.length) return Promise.resolve()
    return runExclusive(() => importFiles(files, input), 'Could not attach the file.', true)
  }

  function restoreCopiedContext(records: readonly PromptAttachment[], paths: readonly string[]): Promise<void> {
    return runExclusive(
      () => restoreContext(records, paths, input),
      'Could not restore a copied file reference.',
      false,
    )
  }

  /** The next paste (Ctrl+Shift+V) stays plain text even when it is long enough to become an attachment. */
  function armPlainPaste(): void {
    forcePlainPaste.current = true
    window.setTimeout(() => {
      forcePlainPaste.current = false
    }, PLAIN_PASTE_WINDOW_MS)
  }

  function paste(event: ClipboardEvent): boolean {
    const clipboard = event.clipboardData
    if (!clipboard) return false
    const files = Array.from(clipboard.files)
    if (files.length) {
      void intake(files)
      return true
    }
    const text = clipboard.getData('text/plain')
    if (text) {
      const plainPaste = forcePlainPaste.current
      forcePlainPaste.current = false
      const currentValue = inputRef.current?.getValue() ?? input.value
      const selection = inputRef.current?.getSelection() ?? { start: currentValue.length, end: currentValue.length }
      const pastedText = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
      const nextValue = currentValue.slice(0, selection.start) + pastedText + currentValue.slice(selection.end)
      const copiedFiles = hideFileMentions ? [] : clipboardFileReferences(clipboard.getData('text/html'))
      const copiedAttachments = clipboardAttachmentRecords(clipboard.getData('text/html')).filter(
        attachment => !hideFileMentions || attachment.source !== 'reference',
      )
      if (
        promptPasteUsesAttachment(currentValue, pastedText, selection.start, selection.end, input.maxLength, plainPaste)
      ) {
        void intake([new globalThis.File([pastedText], `pasted-text-${Date.now()}.txt`, { type: 'text/plain' })])
        return true
      }
      inputRef.current?.setValue(nextValue, selection.start + pastedText.length)
      if (copiedFiles.length || copiedAttachments.length) void restoreCopiedContext(copiedAttachments, copiedFiles)
      return true
    }
    return clipboard.types.includes('text/html')
  }

  return { working, run, intake, paste, armPlainPaste }
}
