import type { PromptAttachment, PromptContextSearchResult } from '@watchtower/shared/schemas/prompt-context'
import type { ConversationId, ProjectId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { useCallback, useMemo, useRef, useState } from 'react'

import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { usePromptContextSearch } from '../prompt/prompt-context-hooks.js'
import { commandPromptToken, type PromptTrigger, promptTrigger, skillPromptToken } from '../prompt/prompt-editor.js'
import { type PromptMenuItem, searchPromptItems, slashPromptItems } from '../prompt/prompt-search.js'
import { collectPromptInlineTokens } from '../prompt/prompt-tokens.js'
import { useDebouncedFileTrigger } from '../prompt/use-debounced-file-trigger.js'
import type { NativePromptCommand, SideChatCommands } from './composer-types.js'

/** What the composer's `@`, `/`, `$` and `#` menus search: the Project, checkout and agent it writes to. */
export interface PromptMenuScope {
  readonly projectId: ProjectId | null
  readonly taskId?: TaskId | undefined
  readonly conversationId?: ConversationId | undefined
  readonly checkoutId?: WorkspaceCheckoutId | '' | undefined
  readonly connectionId?: string | undefined
}

export type PromptMenuRow = {
  readonly view: PromptMenuItem
  readonly source: {
    readonly kind:
      | 'action'
      | 'native'
      | 'file'
      | 'skill'
      | 'command'
      | 'providerSkill'
      | 'providerCommand'
      | 'model'
      | 'conversation'
      | 'pullRequest'
    readonly path: string
    readonly label: string
  }
}

function fileRow(path: string): PromptMenuItem {
  const trimmed = path.replace(/[\\/]+$/, '')
  const parentStart = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1
  return {
    id: `file:${path}`,
    label: path.slice(parentStart),
    description: parentStart > 0 ? trimmed.slice(0, parentStart - 1) : undefined,
    category: 'file',
    path,
  }
}

function categoryForContextItem(kind: PromptContextSearchResult['items'][number]['kind']): PromptMenuItem['category'] {
  switch (kind) {
    case 'file':
      return 'file'
    case 'model':
      return 'model'
    case 'conversation':
      return 'conversation'
    case 'pullRequest':
      return 'pullRequest'
    case 'skill':
    case 'providerSkill':
      return 'skill'
    case 'providerCommand':
      return 'native'
    case 'command':
      return 'command'
  }
}

interface PromptMenuInput {
  readonly value: string
  readonly attachmentItems: readonly PromptAttachment[]
  readonly scope: PromptMenuScope
  readonly hideFileMentions: boolean
  readonly sideChat?: SideChatCommands | undefined
  readonly nativeCommands?: readonly NativePromptCommand[] | undefined
  readonly canOpenModelPicker: boolean
}

/**
 * The composer's suggestion menu: the trigger under the caret, the debounced query it searches, the ranked rows and
 * the highlighted one. A menu dismissed with Escape stays closed for that trigger until the caret leaves it.
 */
export function usePromptMenu({
  value,
  attachmentItems,
  scope,
  hideFileMentions,
  sideChat,
  nativeCommands,
  canOpenModelPicker,
}: PromptMenuInput) {
  const [initialTrigger] = useState(() => {
    const candidate = promptTrigger(value, value.length)
    return hideFileMentions && candidate?.kind === 'file' ? null : candidate
  })
  const [trigger, setTrigger] = useState(initialTrigger)
  const [query, setQuery] = useState(initialTrigger)
  const [highlighted, setActive] = useState(0)
  const dismissedRef = useRef<PromptTrigger | null>(null)
  const openTrigger = useCallback(
    (candidate: PromptTrigger | null): void => {
      const dismissed = dismissedRef.current
      const resolved =
        (hideFileMentions && candidate?.kind === 'file') ||
        (candidate && dismissed && candidate.kind === dismissed.kind && candidate.start === dismissed.start)
          ? null
          : candidate
      if (candidate === null || resolved !== null) dismissedRef.current = null
      setTrigger(resolved)
      if (resolved?.kind !== 'file') {
        setQuery(resolved)
        setActive(0)
      }
    },
    [hideFileMentions],
  )
  const hasSkillReference = collectPromptInlineTokens(value).some(token => token.type === 'skill')
  const { projectId, checkoutId, connectionId, taskId, conversationId } = scope
  const request = useMemo(() => {
    const shared = {
      ...(projectId ? { projectId } : {}),
      ...(checkoutId ? { checkoutId } : {}),
      ...(connectionId ? { connectionId } : {}),
      ...(taskId ? { excludeTaskId: taskId } : {}),
      ...(conversationId ? { excludeConversationId: conversationId } : {}),
    }
    if (query) {
      let kind: 'file' | 'command' | 'pullRequest'
      if (query.kind === 'file') kind = 'file'
      else if (query.kind === 'pullRequest') kind = 'pullRequest'
      else kind = 'command'
      return {
        ...shared,
        kind,
        query: query.query,
      }
    }
    // Load the cached catalog as soon as the composer opens, before the first menu trigger.
    return connectionId || hasSkillReference ? { ...shared, kind: 'command' as const, query: '' } : null
  }, [query, projectId, checkoutId, connectionId, taskId, conversationId, hasSkillReference])
  const search = usePromptContextSearch(request)
  const searchData = remoteData(search)
  const promptSkills = useMemo(() => {
    const skills = new Map<string, { readonly name: string; readonly label: string; readonly description?: string }>()
    for (const item of searchData?.items ?? []) {
      if (item.kind === 'skill' || item.kind === 'providerSkill')
        skills.set(item.label.toLocaleLowerCase(), {
          name: item.label,
          label: item.label,
          description: item.description,
        })
    }
    for (const attachment of attachmentItems) {
      if (attachment.source !== 'skill') continue
      const invocation = attachment.token?.trim() ?? skillPromptToken(attachment.name).trim()
      const name = invocation.replace(/^\p{Sc}/u, '')
      const key = name.toLocaleLowerCase()
      if (!skills.has(key)) skills.set(key, { name, label: name })
    }
    return [...skills.values()]
  }, [searchData?.items, attachmentItems])
  const promptCommands = useMemo(
    () => [
      ...new Set([
        ...(nativeCommands ?? []).map(command => command.name),
        ...(searchData?.items ?? [])
          .filter(item => item.kind === 'command' || item.kind === 'providerCommand')
          .map(item => item.label),
        ...attachmentItems
          .filter(attachment => attachment.source === 'command')
          .map(attachment =>
            (attachment.token?.trim() ?? commandPromptToken(attachment.name).trim()).replace(/^\//, ''),
          ),
      ]),
    ],
    [nativeCommands, attachmentItems, searchData?.items],
  )
  const promptStart = (query?.start ?? 1) === 0
  const sourceRows: PromptMenuRow[] = []
  if (query?.kind === 'command') {
    const sideReason = sideChat?.disabledReason ?? undefined
    const actions: Array<{
      readonly path: string
      readonly label: string
      readonly description: string
      readonly disabledReason?: string | undefined
    }> = [
      { path: 'attach', label: 'attach', description: 'Attach files or paste an image' },
      ...(canOpenModelPicker
        ? [{ path: 'model', label: 'model', description: 'Switch response model for this thread' }]
        : []),
      ...(sideChat
        ? [
            {
              path: 'side',
              label: 'side',
              description: sideReason ?? 'Start a side chat',
              disabledReason: sideReason,
            },
            {
              path: 'btw',
              label: 'btw',
              description: sideReason ?? 'Add a side note to this conversation',
              disabledReason: sideReason,
            },
          ]
        : []),
    ]
    for (const action of actions) {
      sourceRows.push({
        view: {
          id: `action:${action.path}`,
          label: action.label,
          description: action.description,
          category: 'action',
          ...(action.disabledReason ? { disabledReason: action.disabledReason } : {}),
        },
        source: { kind: 'action', path: action.path, label: action.label },
      })
    }
    // Native slash commands must start the prompt.
    if (promptStart) {
      for (const command of nativeCommands ?? []) {
        sourceRows.push({
          view: {
            id: `native:${command.name}`,
            label: command.name,
            description: command.description,
            category: 'native',
          },
          source: { kind: 'native', path: command.name, label: command.name },
        })
      }
    }
  }
  for (const entry of searchData?.items ?? []) {
    if (query?.kind === 'skill' && entry.kind !== 'skill' && entry.kind !== 'providerSkill') continue
    if (query?.kind === 'pullRequest' && entry.kind !== 'pullRequest') continue
    if (query?.kind === 'command' && !['skill', 'providerSkill', 'command', 'providerCommand'].includes(entry.kind))
      continue
    if (query?.kind === 'command' && (entry.kind === 'command' || entry.kind === 'providerCommand') && !promptStart)
      continue
    const category = categoryForContextItem(entry.kind)
    sourceRows.push({
      view:
        entry.kind === 'file'
          ? fileRow(entry.path)
          : {
              id: `${entry.kind}:${entry.path}`,
              label: entry.label,
              description: entry.description ?? entry.path,
              category,
              scope: entry.scope ?? (entry.kind === 'skill' ? 'project' : undefined),
              path: entry.path,
            },
      source: { kind: entry.kind, path: entry.path, label: entry.label },
    })
  }
  const seenItems = new Set<string>()
  const uniqueRows = sourceRows.filter(row => {
    let category = row.source.kind
    if (category === 'providerSkill') category = 'skill'
    else if (category === 'native' || category === 'providerCommand') category = 'command'
    const identity = ['file', 'model', 'conversation', 'pullRequest'].includes(row.source.kind)
      ? row.source.path
      : row.source.label.toLocaleLowerCase()
    const key = `${category}:${identity}`
    if (seenItems.has(key)) return false
    seenItems.add(key)
    return true
  })
  let rankedViews: PromptMenuItem[]
  if (query?.kind === 'file' || query?.kind === 'pullRequest') {
    rankedViews = uniqueRows.map(row => row.view)
  } else {
    const availableViews = slashPromptItems(
      uniqueRows.map(row => row.view),
      promptStart || query?.kind !== 'command',
    )
    rankedViews = searchPromptItems(availableViews, query?.query ?? '')
  }
  const byViewId = new Map(uniqueRows.map(row => [row.view.id, row]))
  const items: PromptMenuRow[] = []
  for (const view of rankedViews) {
    const row = byViewId.get(view.id)
    if (row) items.push(row)
  }
  const active = Math.min(highlighted, Math.max(0, items.length - 1))
  let searchStatus = 'No matches in this checkout.'
  if (query?.kind === 'skill') searchStatus = 'No skills found for this agent or checkout.'
  else if (query?.kind === 'pullRequest') searchStatus = 'No pull requests found for this checkout.'
  else if (query?.kind === 'command') searchStatus = 'No skills or commands found for this agent or checkout.'
  const searchError = remoteErrorMessage(search)
  if (searchError) searchStatus = searchError
  else if (query !== trigger || search._tag === 'Loading') {
    if (trigger?.kind === 'file') searchStatus = 'Searching workspace files…'
    else if (trigger?.kind === 'pullRequest') searchStatus = 'Searching pull requests…'
    else if (trigger?.kind === 'skill') searchStatus = 'Searching agent skills…'
    else searchStatus = 'Searching agent skills and commands…'
  }
  useDebouncedFileTrigger(trigger, settled => {
    setQuery(settled)
    setActive(0)
  })
  /** True once the shown rows answer the current trigger, so arrows, Enter and Tab act on them. */
  const suggestionsReady = trigger !== null && query === trigger && search._tag !== 'Loading' && items.length > 0
  /** True while the trigger's search has not answered yet; a send waits for it. */
  const searching = trigger !== null && (query !== trigger || search._tag === 'Loading')

  function closeMenu(): void {
    dismissedRef.current = null
    setTrigger(null)
    setQuery(null)
  }
  function dismissMenu(captured: PromptTrigger | null): void {
    dismissedRef.current = captured
    setTrigger(null)
    setQuery(null)
  }
  function moveHighlight(step: 1 | -1): void {
    setActive(current => (current + step + items.length) % items.length)
  }

  return {
    trigger,
    query,
    items,
    active,
    setActive,
    moveHighlight,
    searchStatus,
    suggestionsReady,
    searching,
    promptSkills,
    promptCommands,
    openTrigger,
    closeMenu,
    dismissMenu,
  }
}
