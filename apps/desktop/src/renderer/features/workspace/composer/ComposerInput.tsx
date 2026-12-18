import { CHAT_DRAG_TYPE, chatLinkToken, chatMentionTarget, readChatDragData } from '@watchtower/shared/chat-links'
import { File, Folder, GitPullRequest, LoaderCircle, Paperclip, Slash } from 'lucide-react'
import { type ComponentProps, useId, useMemo, useRef, useState } from 'react'

import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { remoteData } from '@/renderer/platform/lib/remote.js'
import { cn } from '@/renderer/platform/lib/utils'

import { useWorkspaceConnections } from '../connections/connection-hooks.js'
import { useResolvePromptReference } from '../prompt/prompt-context-hooks.js'
import {
  commandPromptToken,
  continuePromptList,
  filePromptToken,
  promptContextAttachmentIsReferenced,
  type PromptTrigger,
  promptTrigger,
  skillPromptToken,
  visiblePromptAttachments,
} from '../prompt/prompt-editor.js'
import { backspacePromptCodeFence, continuePromptCodeFence, indentPromptBlock } from '../prompt/prompt-markdown.js'
import { promptSkillScopeLabel } from '../prompt/prompt-search.js'
import { PromptAttachmentChip } from '../prompt/PromptAttachmentChip.js'
import { PromptMentionResult } from '../prompt/PromptMentionResult.js'
import { WorkspacePromptEditor } from '../prompt/WorkspacePromptEditor.js'
import { ReviewCommentChips } from '../review/ReviewCommentChips.js'
import { useComposer } from './composer-context.js'
import { usePromptHistoryRecall } from './use-prompt-history-recall.js'
import { usePromptMenu } from './use-prompt-menu.js'

const DEFAULT_PROMPT_PLACEHOLDER = 'Ask anything. @ files, / commands, $ skills'
const NO_FILES_PROMPT_PLACEHOLDER = 'Ask anything. / commands, $ skills'
const FILE_REFERENCE_DRAG_TYPE = 'application/x-watchtower-file-reference'

/** The ref of the highlighted menu row: the row that becomes highlighted scrolls into view, keyboard or search alike. */
function scrollIntoNearestView(row: HTMLElement | null): void {
  row?.scrollIntoView({ block: 'nearest' })
}

function focusSoon(focus: () => void): void {
  requestAnimationFrame(focus)
}

function menuLabel(kind: PromptTrigger['kind']): string {
  if (kind === 'file') return 'Files, models, and conversations'
  if (kind === 'pullRequest') return 'Pull requests'
  if (kind === 'skill') return 'Skills'
  return 'Commands'
}

function menuDescription(kind: PromptTrigger['kind']): string {
  if (kind === 'file') return 'Files, models, and conversations'
  if (kind === 'pullRequest') return 'Pull requests in this checkout'
  if (kind === 'skill') return 'Agent and project skills'
  return 'Agent and project skills and commands'
}

/**
 * The composer card: review chips, the suggestion menu, attachment chips, the rich prompt editor and its toolbar.
 * Children go in the toolbar after the attach button (agent picker, permissions, `ComposerActions`).
 */
export function ComposerInput({ className, children, ...props }: ComponentProps<'div'>): React.JSX.Element {
  const composer = useComposer()
  const { inputRef, draft, attachments, scope, intake } = composer
  const hideFileMentions = composer.mentions === 'no-files'
  const agentPicker = composer.agentPickerRef
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const menuId = useId()
  const connections = remoteData(useWorkspaceConnections())?.items
  // The editor's token catalog compares it by identity.
  const connectionIds = useMemo(() => connections?.map(item => item.connectionId) ?? [], [connections])
  const resolvePromptReference = useResolvePromptReference()
  const history = usePromptHistoryRecall(composer.history, inputRef)
  const menu = usePromptMenu({
    value: draft.value,
    attachmentItems: attachments.items,
    scope,
    hideFileMentions,
    sideChat: composer.sideChat,
    nativeCommands: composer.nativeCommands,
    canOpenModelPicker: agentPicker !== undefined,
  })
  const { trigger, items, active } = menu
  const working = intake.working
  const visibleAttachments = visiblePromptAttachments(attachments.items).filter(
    item => !promptContextAttachmentIsReferenced(draft.value, item),
  )
  const referenceScope = {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.checkoutId ? { checkoutId: scope.checkoutId } : {}),
  }

  function openAgentPicker(query?: string): void {
    agentPicker?.current?.open(query)
  }

  function updateTriggerFromInput(value: string, start: number, end: number): void {
    menu.openTrigger(start === end ? promptTrigger(value, start) : null)
  }

  function update(value: string, start: number, end: number): void {
    history.noteEdit()
    for (const attachment of attachments.items) {
      const legacyImage =
        attachment.source === 'file' &&
        attachment.mediaType.startsWith('image/') &&
        !attachment.annotation &&
        !promptContextAttachmentIsReferenced(draft.value, attachment)
      if (!legacyImage && !promptContextAttachmentIsReferenced(value, attachment)) attachments.remove(attachment.id)
    }
    draft.onChange(value)
    updateTriggerFromInput(value, start, end)
  }

  /** Replaces the trigger's text with `text` and puts the caret after it. */
  function insertAtTrigger(captured: PromptTrigger, capturedValue: string, text: string): void {
    const next = `${capturedValue.slice(0, captured.start)}${text}${capturedValue.slice(captured.end)}`
    inputRef.current?.setValue(next, captured.start + text.length)
  }

  function pick(index: number): void {
    const item = items[index]
    if (!item || !trigger || working) return
    const capturedTrigger = trigger
    const capturedValue = inputRef.current?.getValue() ?? draft.value
    const focus = () => inputRef.current?.focus()
    const kind = item.source.kind
    if (kind === 'action') {
      if (item.view.disabledReason) return
      if (item.source.path === 'side' || item.source.path === 'btw') {
        // The command only inserts text; a side chat is created when the message is sent.
        insertAtTrigger(capturedTrigger, capturedValue, `/${item.source.path} `)
        menu.closeMenu()
        focusSoon(focus)
        return
      }
      insertAtTrigger(capturedTrigger, capturedValue, '')
      menu.closeMenu()
      if (item.source.path === 'attach') fileRef.current?.click()
      else if (item.source.path === 'model') openAgentPicker(capturedTrigger.modelQuery)
      return
    }
    let inserted: string | null = null
    if (kind === 'native' || kind === 'providerCommand') inserted = `/${item.source.label} `
    else if (kind === 'providerSkill') inserted = skillPromptToken(item.source.label)
    else if (kind === 'model') inserted = `${item.source.path} `
    else if (kind === 'conversation') {
      // A chat is cited by a link to it; the agent reads the chat itself when the message runs.
      const target = chatMentionTarget(item.source.path)
      if (!target) return
      inserted = chatLinkToken(item.source.label, target)
    }
    if (inserted !== null) {
      insertAtTrigger(capturedTrigger, capturedValue, inserted)
      menu.closeMenu()
      focusSoon(focus)
      return
    }
    const source = item.source
    menu.closeMenu()
    if (kind === 'pullRequest') {
      void intake.run(async () => {
        const resolved = await resolvePromptReference({ kind: 'pullRequest', path: source.path, ...referenceScope })
        // A slow reference read must not overwrite edits made while it was loading.
        if ((inputRef.current?.getValue() ?? capturedValue) !== capturedValue) return
        insertAtTrigger(capturedTrigger, capturedValue, resolved.text)
        focusSoon(focus)
      }, 'Could not resolve the selected reference.')
      return
    }
    if (kind !== 'file' && kind !== 'skill' && kind !== 'command') return
    void intake.run(async () => {
      const attachment = await attachments.attach({ ...referenceScope, path: source.path, kind })
      if ((inputRef.current?.getValue() ?? capturedValue) !== capturedValue) return
      attachments.add(attachment)
      let token = ''
      if (kind === 'file') token = filePromptToken(source.path)
      else if (kind === 'skill') token = `${(attachment.token ?? skillPromptToken(source.path).trim()).trim()} `
      else token = `${(attachment.token ?? commandPromptToken(source.path).trim()).trim()} `
      insertAtTrigger(capturedTrigger, capturedValue, token)
      focusSoon(focus)
    }, 'Could not attach the selected context.')
  }

  /** A block edit for Tab, Backspace or Enter at the caret, applied in place of the key. */
  function applyBlockEdit(event: globalThis.KeyboardEvent): boolean {
    const value = inputRef.current?.getValue() ?? draft.value
    const selection = inputRef.current?.getSelection() ?? { start: value.length, end: value.length }
    let edit: { readonly value: string; readonly start: number; readonly end: number } | null = null
    if (event.key === 'Tab' && !trigger) edit = indentPromptBlock(value, selection.start, selection.end, event.shiftKey)
    else if (event.key === 'Backspace' && !trigger)
      edit = backspacePromptCodeFence(value, selection.start, selection.end)
    else if (event.key === 'Enter') edit = continuePromptCodeFence(value, selection.start, selection.end)
    if (edit) {
      event.preventDefault()
      inputRef.current?.setValue(edit.value, edit.start, edit.end)
      return true
    }
    if (event.key !== 'Enter' || !event.shiftKey) return false
    const continuation = continuePromptList(value, selection.start, selection.end)
    if (!continuation) return false
    event.preventDefault()
    inputRef.current?.setValue(continuation.value, continuation.caret)
    return true
  }

  function keyDown(event: globalThis.KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    const modifier = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (modifier && event.shiftKey && key === 'v') {
      intake.armPlainPaste()
      return
    }
    if (modifier && !event.altKey && !event.shiftKey && key === 's') {
      event.preventDefault()
      composer.stashOrRestore()
      return
    }
    if (key === 'm' && event.shiftKey && modifier && agentPicker) {
      event.preventDefault()
      menu.closeMenu()
      openAgentPicker()
      return
    }
    if (trigger) {
      if (event.key === 'Escape') {
        event.preventDefault()
        menu.dismissMenu(trigger)
        return
      }
      if (menu.suggestionsReady && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        menu.moveHighlight(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      const picks = (event.key === 'Enter' && !modifier) || (event.key === 'Tab' && !event.shiftKey)
      if (menu.suggestionsReady && picks) {
        event.preventDefault()
        pick(active)
        return
      }
    }
    if (!trigger && history.recall(event, draft.value, attachments.items.length > 0)) return
    if (applyBlockEdit(event)) return
    // Uploads and context reads must finish before capturing immutable send intent.
    if (event.key === 'Enter' && !event.shiftKey && (working || menu.searching)) {
      event.preventDefault()
      return
    }
    draft.onKeyDown(event)
  }

  function dragOver(event: React.DragEvent<HTMLDivElement>): void {
    const types = event.dataTransfer.types
    if (
      types.includes('Files') ||
      (!hideFileMentions && (types.includes(FILE_REFERENCE_DRAG_TYPE) || types.includes(CHAT_DRAG_TYPE)))
    ) {
      event.preventDefault()
      setDragging(true)
    }
  }

  function drop(event: React.DragEvent<HTMLDivElement>): void {
    const chat = hideFileMentions ? null : readChatDragData(event.dataTransfer.getData(CHAT_DRAG_TYPE))
    let reference = event.dataTransfer.getData(FILE_REFERENCE_DRAG_TYPE)
    // A chat cannot cite itself, as in the `@` list.
    if (chat) reference = chat.target.taskId === scope.taskId ? '' : chatLinkToken(chat.title, chat.target)
    if (chat || (!hideFileMentions && reference)) {
      event.preventDefault()
      event.stopPropagation()
      setDragging(false)
      if (!reference) return
      const value = inputRef.current?.getValue() ?? draft.value
      const selection = inputRef.current?.getSelection() ?? { start: value.length, end: value.length }
      // A chip starts a word, so a drop right after text is separated from it.
      const before = value.slice(0, selection.start)
      const inserted = before && !/\s$/.test(before) ? ` ${reference}` : reference
      inputRef.current?.setValue(`${before}${inserted}${value.slice(selection.end)}`, selection.start + inserted.length)
      inputRef.current?.focus()
      return
    }
    if (event.dataTransfer.files.length) {
      event.preventDefault()
      setDragging(false)
      void intake.intake(Array.from(event.dataTransfer.files))
    }
  }

  return (
    <div
      data-slot="composer-input"
      aria-busy={working}
      className={cn(
        'border-border bg-card focus-within:border-ring focus-within:ring-ring/50 relative rounded-2xl border shadow-[var(--card-shadow)] transition-colors focus-within:ring-3',
        dragging && 'ring-ring ring-2',
        className,
      )}
      {...props}
      onDragOver={dragOver}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={drop}
    >
      {composer.reviewOwnerKey && <ReviewCommentChips ownerKey={composer.reviewOwnerKey} />}
      {trigger && (
        <div
          data-slot="composer-menu"
          className={cn(
            'text-popover-foreground absolute inset-x-5.5 z-20 overflow-hidden border p-1',
            trigger.kind === 'file'
              ? 'bg-card bottom-[calc(100%-1px)] rounded-t-2xl border-b-0 pb-2 shadow-[var(--card-shadow)]'
              : 'bg-popover bottom-full mb-2 rounded-2xl shadow-md',
          )}
          role="listbox"
          id={menuId}
          aria-label={menuLabel(trigger.kind)}
        >
          <p className="sr-only">{menuDescription(trigger.kind)}</p>
          <div className="max-h-72 min-h-0 overflow-y-auto">
            {menu.query === trigger &&
              items.map((item, index) => (
                <button
                  key={item.view.id}
                  id={`${menuId}-${index}`}
                  ref={index === active ? scrollIntoNearestView : undefined}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  aria-disabled={item.view.disabledReason ? true : undefined}
                  className={cn(
                    'flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs',
                    index === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent',
                    item.view.disabledReason && 'opacity-60',
                  )}
                  onMouseDown={event => event.preventDefault()}
                  onMouseEnter={() => menu.setActive(index)}
                  onClick={() => pick(index)}
                >
                  {trigger.kind === 'file' ? (
                    <PromptMentionResult item={item.view} />
                  ) : (
                    <>
                      {item.view.category === 'file' ? (
                        item.view.path?.endsWith('/') ? (
                          <Folder className="text-muted-foreground size-4 shrink-0" />
                        ) : (
                          <File className="text-muted-foreground size-4 shrink-0" />
                        )
                      ) : item.view.category === 'pullRequest' ? (
                        <GitPullRequest className="text-muted-foreground size-4 shrink-0" />
                      ) : item.view.category === 'model' || item.view.category === 'conversation' ? (
                        <File className="text-muted-foreground size-4 shrink-0" />
                      ) : (
                        <Slash className="text-muted-foreground size-4 shrink-0" />
                      )}
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <span className="max-w-[45%] min-w-0 shrink-0 truncate font-medium">
                          {item.view.category === 'file' ? (
                            item.view.label
                          ) : item.view.category === 'model' || item.view.category === 'conversation' ? (
                            `@${item.view.label}`
                          ) : item.view.category === 'pullRequest' ? (
                            item.view.label
                          ) : trigger.kind === 'skill' ? (
                            `$${item.view.label}`
                          ) : item.view.category === 'skill' ? (
                            <>
                              <span className="text-muted-foreground">/skill:</span>
                              {item.view.label}
                            </>
                          ) : (
                            `/${item.view.label}`
                          )}
                        </span>
                        {item.view.description && (
                          <span className="text-muted-foreground min-w-0 flex-1 truncate">{item.view.description}</span>
                        )}
                        {item.view.category === 'skill' && (
                          <Badge variant="secondary" className="ms-auto shrink-0">
                            <Folder data-icon="inline-start" />
                            {promptSkillScopeLabel(item.view.scope)}
                          </Badge>
                        )}
                      </span>
                    </>
                  )}
                </button>
              ))}
            {(!items.length || menu.query !== trigger) && (
              <p className="text-muted-foreground px-4 pt-3.5 pb-7 text-xs" role="status">
                {menu.searchStatus}
              </p>
            )}
          </div>
        </div>
      )}
      {visibleAttachments.length > 0 && (
        <ul
          data-slot="composer-attachments"
          className="flex max-h-32 flex-wrap gap-2 overflow-auto px-3 pt-3"
          aria-label="Attachments"
        >
          {visibleAttachments.map(item => (
            <li key={item.id}>
              <PromptAttachmentChip attachment={item} onRemove={() => attachments.remove(item.id)} />
            </li>
          ))}
        </ul>
      )}
      <WorkspacePromptEditor
        onOpenFile={composer.onOpenFile}
        inputRef={inputRef}
        value={draft.value}
        skills={menu.promptSkills}
        commands={menu.promptCommands}
        hideFileMentions={hideFileMentions}
        connectionIds={connectionIds}
        attachments={attachments.items}
        onChange={update}
        onSelectionChange={updateTriggerFromInput}
        onKeyDown={keyDown}
        onPaste={intake.paste}
        placeholder={
          composer.placeholder ?? (hideFileMentions ? NO_FILES_PROMPT_PLACEHOLDER : DEFAULT_PROMPT_PLACEHOLDER)
        }
        describedBy={composer.hintId}
        controls={trigger ? menuId : undefined}
        expanded={Boolean(trigger)}
        activeDescendant={trigger && items[active] ? `${menuId}-${active}` : undefined}
        autoFocus={composer.autoFocus}
        maxLength={draft.maxLength}
        richText
      />
      <div data-slot="composer-toolbar" className="flex flex-wrap items-center gap-1 px-2.5 pb-2.5">
        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          aria-label="Attach files"
          onChange={event => {
            void intake.intake(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />
        <TextTooltip
          label="Attach files or paste an image"
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Attach files"
              disabled={working}
              onClick={() => fileRef.current?.click()}
            >
              {working ? <LoaderCircle className="size-4 animate-spin" /> : <Paperclip className="size-4" />}
            </Button>
          }
        />
        {children}
      </div>
      {dragging && (
        <div className="bg-card/95 pointer-events-none absolute inset-0 flex items-center justify-center rounded-2xl text-sm">
          Drop files to attach
        </div>
      )}
    </div>
  )
}
