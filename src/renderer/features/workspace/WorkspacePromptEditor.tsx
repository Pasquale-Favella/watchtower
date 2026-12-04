import { Extension, type JSONContent, mergeAttributes, Node } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Plugin as ProseMirrorPlugin } from '@tiptap/pm/state'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { EditorContent, type NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { createContext, type Ref, useContext, useImperativeHandle, useRef } from 'react'

import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@/renderer/components/ui/popover.js'
import { CHAT_DRAG_TYPE } from '@/shared/chat-links.js'
import { promptAnnotationLabel } from '@/shared/prompt-annotations.js'
import type { PromptAttachment } from '@/shared/schemas/prompt-context.js'

import { commandPromptToken, limitPromptEdit } from './prompt-editor.js'
import { type PromptInlineToken, type PromptSegment, splitPromptTokens } from './prompt-tokens.js'
import { PromptAnnotationChip } from './PromptAnnotationChip.js'
import { PromptAttachmentChip } from './PromptAttachmentChip.js'
import { PromptModelChip } from './PromptModelChip.js'
import { PromptReferenceChip, promptReferenceChipClass } from './PromptReferenceChip.js'
import {
  editorAttributes,
  markdownRichTextKey,
  usePromptEditorAttributes,
  usePromptEditorRefSync,
  usePromptEditorRichText,
  usePromptEditorValueSync,
} from './use-prompt-editor-sync.js'

export type PromptInputSelection = {
  readonly start: number
  readonly end: number
}

export type PromptInputHandle = {
  focus(): void
  getValue(): string
  getSelection(): PromptInputSelection
  isCaretOnFirstVisualLine(): boolean
  isCaretOnLastVisualLine(): boolean
  setValue(value: string, cursor?: number, selectionEnd?: number): void
}

type Props = {
  readonly value: string
  readonly skills: readonly { readonly name: string; readonly label: string; readonly description?: string }[]
  readonly commands: readonly string[]
  readonly attachments: readonly PromptAttachment[]
  readonly onChange: (value: string, start: number, end: number) => void
  readonly onSelectionChange: (value: string, start: number, end: number) => void
  readonly onKeyDown: (event: globalThis.KeyboardEvent) => void
  readonly onPaste: (event: ClipboardEvent) => boolean
  readonly inputRef: Ref<PromptInputHandle>
  readonly placeholder: string
  readonly describedBy?: string
  readonly controls?: string
  readonly expanded: boolean
  readonly activeDescendant?: string
  readonly autoFocus?: boolean
  readonly maxLength: number
  readonly richText?: boolean
  readonly hideFileMentions?: boolean
  /** Detected Harness Connections; a model mention of another connection stays plain text. */
  readonly connectionIds?: readonly string[]
  readonly onOpenFile?: ((path: string) => void) | undefined
}

const PromptFileNavigationContext = createContext<((path: string) => void) | undefined>(undefined)

type PromptRun = {
  readonly markdownStart: number
  readonly markdownEnd: number
  readonly pmStart: number
  readonly pmEnd: number
  readonly atom: boolean
}

type PromptDocument = {
  readonly value: string
  readonly runs: readonly PromptRun[]
  readonly inlineTokens: readonly PromptInlineToken[]
  readonly paragraphs: readonly {
    readonly markdownStart: number
    readonly markdownEnd: number
    readonly pmStart: number
    readonly pmEnd: number
  }[]
}

type PromptEditorInstance = NonNullable<ReturnType<typeof useEditor>>

const PROMPT_MENTION_CLASS = `${promptReferenceChipClass('file')} data-[selected=true]:bg-accent data-[selected=true]:ring-ring/50 data-[selected=true]:ring-1`

function PromptMentionView({ node, selected }: NodeViewProps): React.JSX.Element {
  const openFile = useContext(PromptFileNavigationContext)
  const path = String(node.attrs.path ?? '')
  const attachment = node.attrs.record as PromptAttachment | null
  return (
    <NodeViewWrapper
      as="span"
      data-composer-mention=""
      data-selected={selected || undefined}
      data-prompt-attachment={attachment ? JSON.stringify(attachment) : undefined}
      path={path}
      contentEditable={false}
      spellCheck={false}
      dir="ltr"
      aria-label={openFile ? undefined : `File reference ${path}`}
      className="data-[selected=true]:bg-accent data-[selected=true]:ring-ring/50 data-[selected=true]:ring-1"
    >
      {openFile ? (
        <button
          type="button"
          aria-label={`File reference ${path}`}
          className="cursor-pointer align-baseline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          onClick={() => openFile(path)}
        >
          <PromptReferenceChip kind="file" path={path} label={String(node.attrs.label ?? '')} />
        </button>
      ) : (
        <PromptReferenceChip kind="file" path={path} label={String(node.attrs.label ?? '')} />
      )}
    </NodeViewWrapper>
  )
}

const PromptMention = Node.create({
  name: 'composer-mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      path: { default: '' },
      source: { default: '' },
      label: { default: '' },
      record: { default: null },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-composer-mention]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    const attachment = node.attrs.record as PromptAttachment | null
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-composer-mention': '',
        ...(attachment ? { 'data-prompt-attachment': JSON.stringify(attachment) } : {}),
        contenteditable: 'false',
        class: PROMPT_MENTION_CLASS,
        title: node.attrs.path,
        'aria-label': `File reference ${node.attrs.path}`,
      }),
      node.attrs.label,
    ]
  },
  addNodeView() {
    return ReactNodeViewRenderer(PromptMentionView)
  },
})

function PromptAttachmentView({ node, selected, editor, getPos }: NodeViewProps): React.JSX.Element {
  const attachment = node.attrs.record as PromptAttachment | null
  function remove(): void {
    const position = getPos()
    if (typeof position === 'number')
      editor
        .chain()
        .focus()
        .deleteRange({ from: position, to: position + node.nodeSize })
        .run()
  }
  let content: React.JSX.Element | string = 'Attachment'
  if (attachment?.annotation) content = <PromptAnnotationChip attachment={attachment} onRemove={remove} />
  else if (attachment) content = <PromptAttachmentChip attachment={attachment} onRemove={remove} />
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      spellCheck={false}
      data-composer-attachment=""
      data-selected={selected || undefined}
      data-prompt-attachment={attachment ? JSON.stringify(attachment) : undefined}
      className="data-[selected=true]:bg-accent data-[selected=true]:ring-ring/50 rounded-sm data-[selected=true]:ring-1"
    >
      {content}
    </NodeViewWrapper>
  )
}

const PromptAttachment = Node.create({
  name: 'composer-attachment',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      record: { default: null },
      source: { default: '' },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-composer-attachment]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    const attachment = node.attrs.record as PromptAttachment | null
    const label = attachment?.annotation
      ? promptAnnotationLabel(attachment.annotation)
      : (attachment?.name ?? 'Attachment')
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-composer-attachment': '',
        'data-prompt-attachment': attachment ? JSON.stringify(attachment) : '',
        contenteditable: 'false',
        class: 'bg-muted/70 text-muted-foreground rounded-sm px-1 text-[0.9em]',
        title: `${label}${attachment?.mediaType ? ` (${attachment.mediaType})` : ''}`,
        'aria-label': `Attachment ${label}`,
      }),
      label,
    ]
  },
  addNodeView() {
    return ReactNodeViewRenderer(PromptAttachmentView)
  },
})

function PromptSkillView({ node, selected }: NodeViewProps): React.JSX.Element {
  const label = String(node.attrs.label ?? node.attrs.skillName ?? '')
  const description = String(node.attrs.description ?? '').trim()
  const isCommand = String(node.attrs.prefix ?? '$') === '/'
  return (
    <NodeViewWrapper
      as="span"
      data-composer-skill=""
      contentEditable={false}
      spellCheck={false}
      data-selected={selected || undefined}
      className="data-[selected=true]:bg-accent data-[selected=true]:ring-ring/50 relative inline-flex max-w-full items-baseline rounded-sm select-none data-[selected=true]:ring-1"
    >
      <Popover>
        <PopoverTrigger
          className="cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          aria-label={`${isCommand ? 'Command' : 'Skill'} ${label}. Show details`}
        >
          <PromptReferenceChip kind={isCommand ? 'command' : 'skill'} label={label} />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          className="w-80 max-w-[calc(100vw-2rem)] gap-3 p-4"
          aria-label={`${isCommand ? 'Command' : 'Skill'} ${label}`}
        >
          <PopoverTitle>{label}</PopoverTitle>
          <PopoverDescription className="break-words whitespace-pre-wrap">
            {description || `No description is available for this ${isCommand ? 'command' : 'skill'}.`}
          </PopoverDescription>
        </PopoverContent>
      </Popover>
    </NodeViewWrapper>
  )
}

const PromptSkill = Node.create({
  name: 'composer-skill',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      skillName: { default: '' },
      description: { default: '' },
      source: { default: '' },
      label: { default: '' },
      prefix: { default: '$' },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-composer-skill]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-composer-skill': '',
        contenteditable: 'false',
        class: promptReferenceChipClass(node.attrs.prefix === '/' ? 'command' : 'skill'),
        title: `${node.attrs.prefix}${node.attrs.label}`,
        'aria-label': `${node.attrs.prefix === '/' ? 'Command' : 'Skill'} ${node.attrs.label}`,
      }),
      node.attrs.label,
    ]
  },
  addNodeView() {
    return ReactNodeViewRenderer(PromptSkillView)
  },
})

const chipWrapperClass =
  'data-[selected=true]:bg-accent data-[selected=true]:ring-ring/50 relative inline-flex max-w-full items-baseline rounded-sm select-none data-[selected=true]:ring-1'

function PromptReferenceView({ node, selected }: NodeViewProps): React.JSX.Element {
  const kind = node.attrs.kind === 'pullRequest' ? 'pullRequest' : 'conversation'
  const label = String(node.attrs.label ?? '')
  return (
    <NodeViewWrapper
      as="span"
      data-composer-reference=""
      data-selected={selected || undefined}
      contentEditable={false}
      spellCheck={false}
      aria-label={`${kind === 'pullRequest' ? 'Pull request' : 'Chat'} reference ${label}`}
      className={chipWrapperClass}
    >
      <PromptReferenceChip kind={kind} label={label} path={String(node.attrs.path ?? '')} />
    </NodeViewWrapper>
  )
}

/** A chat or pull request snapshot reference, shown by its source rather than by the snapshot file. */
const PromptReference = Node.create({
  name: 'composer-reference',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      path: { default: '' },
      kind: { default: 'conversation' },
      label: { default: '' },
      source: { default: '' },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-composer-reference]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    const kind = node.attrs.kind === 'pullRequest' ? 'pullRequest' : 'conversation'
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-composer-reference': '',
        contenteditable: 'false',
        class: promptReferenceChipClass(kind),
        title: node.attrs.label,
        'aria-label': `${kind === 'pullRequest' ? 'Pull request' : 'Chat'} reference ${node.attrs.label}`,
      }),
      node.attrs.label,
    ]
  },
  addNodeView() {
    return ReactNodeViewRenderer(PromptReferenceView)
  },
})

function PromptModelView({ node, selected }: NodeViewProps): React.JSX.Element {
  return (
    <NodeViewWrapper
      as="span"
      data-composer-model=""
      data-selected={selected || undefined}
      contentEditable={false}
      spellCheck={false}
      aria-label={`Model ${String(node.attrs.modelId ?? '')}`}
      className={chipWrapperClass}
    >
      <PromptModelChip
        connectionId={String(node.attrs.connectionId ?? '')}
        modelId={String(node.attrs.modelId ?? '')}
        source={String(node.attrs.source ?? '')}
      />
    </NodeViewWrapper>
  )
}

/** A `model:<connectionId>/<modelId>` mention. The text is what the agent reads; the chip only presents it. */
const PromptModel = Node.create({
  name: 'composer-model',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      connectionId: { default: '' },
      modelId: { default: '' },
      source: { default: '' },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-composer-model]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-composer-model': '',
        contenteditable: 'false',
        class: promptReferenceChipClass('model'),
        title: node.attrs.source,
        'aria-label': `Model ${node.attrs.modelId}`,
      }),
      node.attrs.modelId,
    ]
  },
  addNodeView() {
    return ReactNodeViewRenderer(PromptModelView)
  },
})

const PROMPT_EXTENSIONS = [
  StarterKit.configure({
    blockquote: false,
    bulletList: false,
    codeBlock: false,
    heading: false,
    horizontalRule: false,
    listItem: false,
    link: false,
    orderedList: false,
    underline: false,
    dropcursor: false,
    gapcursor: false,
    trailingNode: false,
    code: false,
    listKeymap: false,
    italic: false,
    bold: false,
    strike: false,
  }),
  PromptMention,
  PromptAttachment,
  PromptSkill,
  PromptReference,
  PromptModel,
]

function markdownDecorationPlugin(): ProseMirrorPlugin[] {
  return [
    new Plugin({
      key: markdownRichTextKey,
      state: {
        init: () => true,
        apply: (transaction, enabled) => {
          const next = transaction.getMeta(markdownRichTextKey)
          return typeof next === 'boolean' ? next : enabled
        },
      },
      props: {
        decorations: state =>
          markdownRichTextKey.getState(state)
            ? promptMarkdownDecorations(state.doc, state.selection)
            : DecorationSet.empty,
      },
    }),
  ]
}

const PROMPT_MARKDOWN_EXTENSION = Extension.create({
  name: 'prompt-markdown-decorations',
  addProseMirrorPlugins: markdownDecorationPlugin,
})

function promptMarkdownDecorations(
  doc: ProseMirrorNode,
  selection: { readonly from: number; readonly to: number },
): DecorationSet {
  const snapshot = readDocument(doc)
  const decorations: Decoration[] = []
  const markerStyle = 'font-size:0;line-height:0;opacity:0'

  const decorate = (start: number, end: number, style: string): void => {
    if (start >= end) return
    const from = markdownToPosition(snapshot, start)
    const to = markdownToPosition(snapshot, end, -1)
    if (from < to) decorations.push(Decoration.inline(from, to, { style }))
  }
  const hide = (start: number, end: number, sourceStart: number, sourceEnd: number): void => {
    if (selection.from >= sourceStart && selection.from <= sourceEnd) return
    decorate(start, end, markerStyle)
  }
  const overlapsAtom = (start: number, end: number): boolean =>
    snapshot.inlineTokens.some(token => token.start < end && start < token.end)

  let lineStart = 0
  let fenced: string | null = null
  for (const line of snapshot.value.split('\n')) {
    const lineEnd = lineStart + line.length
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fenced) {
      if (fence?.[1]?.[0] === fenced[0] && fence[1].length >= fenced.length && !fence[2]?.trim()) {
        hide(lineStart, lineStart + line.indexOf(fence[1]) + fence[1].length, lineStart, lineEnd)
        fenced = null
      } else {
        decorate(lineStart, lineEnd, 'font-family:ui-monospace,monospace;background:var(--muted);border-radius:3px')
      }
      lineStart = lineEnd + 1
      continue
    }
    if (fence) {
      const fenceStart = lineStart + line.indexOf(fence[1] ?? '')
      hide(fenceStart, fenceStart + (fence[1]?.length ?? 0), lineStart, lineEnd)
      fenced = fence[1] ?? null
      lineStart = lineEnd + 1
      continue
    }

    const heading = /^( {0,3})(#{1,6})(\s+)/.exec(line)
    const quote = /^(\s{0,3}>\s?)/.exec(line)
    const task = /^(\s*)([-*+]\s+|\d+[.)]\s+)(\[[ xX]\]\s+)?/.exec(line)
    const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.exec(line)
    if (heading) {
      const markerEnd = lineStart + heading[0].length
      hide(lineStart + heading[1].length, markerEnd, lineStart, lineEnd)
      decorate(markerEnd, lineEnd, 'font-size:1.2em;font-weight:650')
    } else if (quote) {
      const markerEnd = lineStart + quote[0].length
      hide(lineStart, markerEnd, lineStart, lineEnd)
      decorate(markerEnd, lineEnd, 'display:block;border-left:2px solid currentColor;padding-left:0.65em;opacity:.85')
    } else if (task) {
      const markerEnd = lineStart + task[0].length
      hide(lineStart, markerEnd, lineStart, lineEnd)
      decorate(markerEnd, lineEnd, 'display:block;padding-left:1.25em')
    } else if (rule && line.length) {
      hide(lineStart, lineEnd, lineStart, lineEnd)
      const paragraph = snapshot.paragraphs.find(item => item.markdownStart === lineStart)
      if (paragraph && paragraph.pmEnd > paragraph.pmStart)
        decorations.push(
          Decoration.inline(paragraph.pmStart, paragraph.pmEnd, {
            style: 'display:block;border-bottom:1px solid currentColor;height:1em',
          }),
        )
    }
    lineStart = lineEnd + 1
  }

  const patterns: readonly { regex: RegExp; style: string; delimiter: (match: RegExpExecArray) => number }[] = [
    { regex: /(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, style: 'font-weight:700', delimiter: match => match[1]?.length ?? 2 },
    { regex: /(~~)(?=\S)(.+?)(?<=\S)\1/g, style: 'text-decoration:line-through', delimiter: () => 2 },
    {
      regex: /(`+)([^`\n]+?)\1/g,
      style: 'font-family:ui-monospace,monospace;background:var(--muted);border-radius:3px',
      delimiter: match => match[1]?.length ?? 1,
    },
    { regex: /(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)/g, style: 'font-style:italic', delimiter: () => 1 },
    { regex: /(?<!_)_(?!\s)(.+?)(?<!\s)_(?!_)/g, style: 'font-style:italic', delimiter: () => 1 },
  ]
  for (const { regex, style, delimiter } of patterns) {
    for (const match of snapshot.value.matchAll(regex)) {
      const source = match[0]
      const start = match.index ?? 0
      const end = start + source.length
      if (overlapsAtom(start, end)) continue
      const markerLength = delimiter(match)
      const contentStart = start + markerLength
      const contentEnd = end - markerLength
      decorate(contentStart, contentEnd, style)
      hide(start, contentStart, start, end)
      hide(contentEnd, end, start, end)
    }
  }
  return DecorationSet.create(doc, decorations)
}

type PromptTokenCatalog = Pick<Props, 'skills' | 'commands' | 'attachments' | 'hideFileMentions' | 'connectionIds'>

function documentContent(
  value: string,
  { skills, commands, attachments, hideFileMentions, connectionIds }: PromptTokenCatalog,
  preserveTrailingFrom: readonly PromptInlineToken[] = [],
): JSONContent {
  const paragraphs: JSONContent[][] = [[]]
  const appendText = (text: string) => {
    const lines = text.split('\n')
    for (const [index, line] of lines.entries()) {
      if (line) paragraphs[paragraphs.length - 1]?.push({ type: 'text', text: line })
      if (index < lines.length - 1) paragraphs.push([])
    }
  }

  const segments = splitPromptTokens(value, name => skills.find(skill => skill.name === name) ?? null, {
    preserveTrailingFrom,
    resolveCommand: name => {
      const attached = attachments.find(
        attachment =>
          attachment.source === 'command' &&
          (attachment.token?.trim() ?? commandPromptToken(attachment.name).trim()) === `/${name}`,
      )
      const catalogName = commands.find(command => command.replace(/^\//, '') === name)
      return attached || catalogName ? { label: name } : null
    },
    resolveAttachment: id => attachments.find(attachment => attachment.id === id) ?? null,
    resolveReference: path =>
      attachments.find(attachment => attachment.source === 'reference' && attachment.name === path) ?? null,
    resolveModel: connectionId => connectionIds?.includes(connectionId) ?? false,
  })
  for (const segment of segments) {
    if (segment.type === 'text') {
      appendText(segment.text)
    } else if (hideFileMentions && (segment.type === 'mention' || segment.type === 'reference')) {
      appendText(segment.source)
    } else {
      paragraphs[paragraphs.length - 1]?.push(promptTokenNode(segment, skills))
    }
  }

  return {
    type: 'doc',
    content: paragraphs.map(content => ({ type: 'paragraph', ...(content.length ? { content } : {}) })),
  }
}

function promptTokenNode(
  segment: Exclude<PromptSegment, { readonly type: 'text' }>,
  skills: Props['skills'],
): JSONContent {
  if (segment.type === 'mention')
    return {
      type: 'composer-mention',
      attrs: { path: segment.path, source: segment.source, label: segment.label, record: segment.attachment ?? null },
    }
  if (segment.type === 'attachment')
    return {
      type: 'composer-attachment',
      attrs: { record: segment.attachment, source: segment.source },
    }
  if (segment.type === 'reference')
    return {
      type: 'composer-reference',
      attrs: { path: segment.path, kind: segment.kind, label: segment.label, source: segment.source },
    }
  if (segment.type === 'model')
    return {
      type: 'composer-model',
      attrs: { connectionId: segment.connectionId, modelId: segment.modelId, source: segment.source },
    }
  return {
    type: 'composer-skill',
    attrs: {
      skillName: segment.name,
      description: skills.find(skill => skill.name === segment.name)?.description ?? '',
      source: segment.source,
      label: segment.label,
      prefix: segment.type === 'command' ? '/' : (Array.from(segment.source)[0] ?? '$'),
    },
  }
}

const PROMPT_ATOM_NODES: ReadonlySet<string> = new Set([
  'composer-mention',
  'composer-skill',
  'composer-attachment',
  'composer-reference',
  'composer-model',
])

function tokenSource(node: ProseMirrorNode): string {
  return typeof node.attrs.source === 'string' ? node.attrs.source : ''
}

function readDocument(doc: ProseMirrorNode): PromptDocument {
  let value = ''
  const runs: PromptRun[] = []
  const inlineTokens: PromptInlineToken[] = []
  const paragraphs: PromptDocument['paragraphs'][number][] = []
  doc.forEach((block, blockOffset) => {
    if (paragraphs.length) value += '\n'
    const markdownStart = value.length
    const pmStart = blockOffset + 1
    let pmPosition = pmStart
    block.forEach(node => {
      const markdownStart = value.length
      const atom = PROMPT_ATOM_NODES.has(node.type.name)
      const source = atom ? tokenSource(node) : node.type.name === 'hardBreak' ? '\n' : (node.text ?? node.textContent)
      value += source
      if (atom) {
        let token: PromptInlineToken | null = null
        let type: Exclude<PromptInlineToken['type'], 'reference'>
        let tokenValue: string
        const position = { source, start: markdownStart, end: markdownStart + source.length }
        if (node.type.name === 'composer-reference') {
          const path = typeof node.attrs.path === 'string' ? node.attrs.path : ''
          token = path
            ? {
                type: 'reference',
                value: path,
                kind: node.attrs.kind === 'pullRequest' ? 'pullRequest' : 'conversation',
                label: String(node.attrs.label ?? ''),
                ...position,
              }
            : null
          type = 'mention'
          tokenValue = ''
        } else if (node.type.name === 'composer-model') {
          type = 'model'
          tokenValue = `${String(node.attrs.connectionId ?? '')}/${String(node.attrs.modelId ?? '')}`
        } else if (node.type.name === 'composer-mention') {
          type = 'mention'
          tokenValue = typeof node.attrs.path === 'string' ? node.attrs.path : ''
        } else if (node.type.name === 'composer-attachment') {
          type = 'attachment'
          const record = node.attrs.record as PromptAttachment | null
          tokenValue = record?.id ?? ''
        } else {
          type = node.attrs.prefix === '/' ? 'command' : 'skill'
          tokenValue = typeof node.attrs.skillName === 'string' ? node.attrs.skillName : ''
        }
        if (token) inlineTokens.push(token)
        else if (tokenValue) inlineTokens.push({ type, value: tokenValue, ...position })
      }
      runs.push({
        markdownStart,
        markdownEnd: value.length,
        pmStart: pmPosition,
        pmEnd: pmPosition + node.nodeSize,
        atom,
      })
      pmPosition += node.nodeSize
    })
    paragraphs.push({
      markdownStart,
      markdownEnd: value.length,
      pmStart,
      pmEnd: pmPosition,
    })
  })
  return { value, runs, inlineTokens, paragraphs }
}

function markdownToPosition(map: PromptDocument, markdownPosition: number, assoc = 1): number {
  const bounded = Math.max(0, Math.min(map.value.length, markdownPosition))
  for (const run of map.runs) {
    if (bounded < run.markdownStart || bounded > run.markdownEnd) continue
    if (run.atom) {
      if (bounded <= run.markdownStart) return run.pmStart
      if (bounded >= run.markdownEnd) return run.pmEnd
      return assoc < 0 ? run.pmStart : run.pmEnd
    }
    return run.pmStart + Math.min(bounded - run.markdownStart, run.pmEnd - run.pmStart)
  }
  for (const paragraph of map.paragraphs) {
    if (bounded >= paragraph.markdownStart && bounded <= paragraph.markdownEnd) {
      return Math.min(paragraph.pmEnd, paragraph.pmStart + bounded - paragraph.markdownStart)
    }
    if (bounded === paragraph.markdownEnd + 1) {
      const next = map.paragraphs.find(candidate => candidate.markdownStart === bounded)
      if (next) return next.pmStart
    }
  }
  return map.paragraphs.at(-1)?.pmEnd ?? 1
}

function positionToMarkdown(map: PromptDocument, position: number): number {
  for (const run of map.runs) {
    if (position < run.pmStart || position > run.pmEnd) continue
    if (run.atom) return position <= run.pmStart ? run.markdownStart : run.markdownEnd
    return run.markdownStart + Math.min(position - run.pmStart, run.markdownEnd - run.markdownStart)
  }
  for (const paragraph of map.paragraphs) {
    if (position >= paragraph.pmStart && position <= paragraph.pmEnd) {
      return (
        paragraph.markdownStart +
        Math.min(position - paragraph.pmStart, paragraph.markdownEnd - paragraph.markdownStart)
      )
    }
    if (position < paragraph.pmStart) return paragraph.markdownStart
  }
  return map.value.length
}

function setEditorValue(
  editor: PromptEditorInstance,
  value: string,
  cursor: number,
  catalog: PromptTokenCatalog,
  preserveTrailingFrom: readonly PromptInlineToken[] = [],
  selectionEnd = cursor,
): PromptDocument {
  editor.commands.setContent(documentContent(value, catalog, preserveTrailingFrom), {
    emitUpdate: false,
  })
  const document = readDocument(editor.state.doc)
  editor.commands.setTextSelection({
    from: markdownToPosition(document, cursor),
    to: markdownToPosition(document, selectionEnd),
  })
  return document
}

function selectionRange(document: PromptDocument, from: number, to: number): PromptInputSelection {
  return {
    start: positionToMarkdown(document, from),
    end: positionToMarkdown(document, to),
  }
}

export function WorkspacePromptEditor(props: Props): React.JSX.Element {
  const propsRef = useRef(props)
  const editorRef = useRef<PromptEditorInstance | null>(null)
  const acceptedValueRef = useRef(props.value)
  const editor = useEditor(
    {
      extensions: [...PROMPT_EXTENSIONS, PROMPT_MARKDOWN_EXTENSION],
      content: documentContent(props.value, props),
      // Tiptap focuses the end of the prompt once the editor is mounted.
      autofocus: props.autoFocus ? 'end' : false,
      editorProps: {
        attributes: editorAttributes(props),
        handleKeyDown: (_view, event) => {
          propsRef.current.onKeyDown(event)
          return event.defaultPrevented
        },
        handlePaste: (_view, event) => propsRef.current.onPaste(event),
        // A dragged chat or file reference is inserted by the composer as a chip. The editor only moves the caret to
        // the drop point, so the chip lands there and the dragged text is not inserted a second time.
        handleDrop: (view, event) => {
          const types = event.dataTransfer?.types ?? []
          if (!types.includes(CHAT_DRAG_TYPE) && !types.includes('application/x-watchtower-file-reference'))
            return false
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (at) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at.pos)))
          return true
        },
        clipboardTextSerializer: slice =>
          slice.content.textBetween(0, slice.content.size, '\n', node => tokenSource(node)),
      },
      onUpdate: ({ editor: updated }) => {
        let document = readDocument(updated.state.doc)
        const previousValue = acceptedValueRef.current
        const cursor = positionToMarkdown(document, updated.state.selection.from)
        if (document.value.length > propsRef.current.maxLength) {
          const limited = limitPromptEdit(previousValue, document.value, cursor, propsRef.current.maxLength)
          acceptedValueRef.current = limited.value
          const limitedDocument = setEditorValue(
            updated,
            limited.value,
            limited.cursor,
            propsRef.current,
            document.inlineTokens,
          )
          const selection = selectionRange(limitedDocument, updated.state.selection.from, updated.state.selection.to)
          propsRef.current.onChange(limited.value, selection.start, selection.end)
          return
        }

        acceptedValueRef.current = document.value
        const normalized = updated.schema.nodeFromJSON(
          documentContent(document.value, propsRef.current, document.inlineTokens),
        )
        if (!updated.state.doc.eq(normalized)) {
          document = setEditorValue(updated, document.value, cursor, propsRef.current, document.inlineTokens)
        }
        const selection = selectionRange(document, updated.state.selection.from, updated.state.selection.to)
        propsRef.current.onChange(document.value, selection.start, selection.end)
      },
      onSelectionUpdate: ({ editor: updated }) => {
        const document = readDocument(updated.state.doc)
        const selection = selectionRange(document, updated.state.selection.from, updated.state.selection.to)
        propsRef.current.onSelectionChange(document.value, selection.start, selection.end)
      },
    },
    [],
  )

  usePromptEditorRefSync(editorRef, editor)

  useImperativeHandle(
    props.inputRef,
    () => ({
      focus: () => editorRef.current?.commands.focus(),
      getValue: () => (editorRef.current ? readDocument(editorRef.current.state.doc).value : propsRef.current.value),
      getSelection: () => {
        const current = editorRef.current
        if (!current) return { start: propsRef.current.value.length, end: propsRef.current.value.length }
        const document = readDocument(current.state.doc)
        return selectionRange(document, current.state.selection.from, current.state.selection.to)
      },
      isCaretOnFirstVisualLine: () => {
        const current = editorRef.current
        if (!current) return true
        const selection = current.state.selection
        if (!selection.empty) return false
        const caret = current.view.coordsAtPos(selection.from)
        const first = current.view.coordsAtPos(1)
        return Math.abs(caret.top - first.top) <= 1
      },
      isCaretOnLastVisualLine: () => {
        const current = editorRef.current
        if (!current) return true
        const selection = current.state.selection
        if (!selection.empty) return false
        const caret = current.view.coordsAtPos(selection.from)
        const last = current.view.coordsAtPos(Math.max(1, current.state.doc.content.size - 1))
        return Math.abs(caret.top - last.top) <= 1
      },
      setValue: (value, cursorInput, selectionEndInput) => {
        const cursor = cursorInput ?? value.length
        const selectionEnd = selectionEndInput ?? cursor
        const current = editorRef.current
        if (!current) {
          propsRef.current.onChange(value, cursor, cursor)
          return
        }
        const currentDocument = readDocument(current.state.doc)
        const limited = limitPromptEdit(acceptedValueRef.current, value, cursor, propsRef.current.maxLength)
        acceptedValueRef.current = limited.value
        const document = setEditorValue(
          current,
          limited.value,
          limited.cursor,
          propsRef.current,
          currentDocument.inlineTokens,
          selectionEnd,
        )
        const selection = selectionRange(document, current.state.selection.from, current.state.selection.to)
        propsRef.current.onChange(limited.value, selection.start, selection.end)
      },
    }),
    [],
  )

  usePromptEditorRefSync(propsRef, props)

  usePromptEditorValueSync(
    editor,
    {
      value: props.value,
      skills: props.skills,
      commands: props.commands,
      attachments: props.attachments,
      hideFileMentions: props.hideFileMentions,
      connectionIds: props.connectionIds,
    },
    (current, { value, skills, commands, attachments, hideFileMentions, connectionIds }) => {
      if (!current) return
      const catalog = {
        skills,
        commands,
        attachments,
        ...(hideFileMentions ? { hideFileMentions } : {}),
        ...(connectionIds ? { connectionIds } : {}),
      }
      const snapshot = readDocument(current.state.doc)
      const cursor =
        snapshot.value === value ? positionToMarkdown(snapshot, current.state.selection.from) : value.length
      const normalized = current.schema.nodeFromJSON(documentContent(value, catalog, snapshot.inlineTokens))
      if (snapshot.value !== value || !current.state.doc.eq(normalized)) {
        acceptedValueRef.current = value
        const document = setEditorValue(current, value, cursor, catalog, snapshot.inlineTokens)
        const selection = selectionRange(document, current.state.selection.from, current.state.selection.to)
        propsRef.current.onSelectionChange(value, selection.start, selection.end)
      }
      acceptedValueRef.current = value
    },
  )

  usePromptEditorAttributes(editor, {
    placeholder: props.placeholder,
    describedBy: props.describedBy,
    controls: props.controls,
    expanded: props.expanded,
    activeDescendant: props.activeDescendant,
  })

  usePromptEditorRichText(editor, props.richText !== false)

  return (
    <div className="relative min-h-24">
      <PromptFileNavigationContext value={props.onOpenFile}>
        <EditorContent editor={editor} />
      </PromptFileNavigationContext>
      {!props.value && (
        <div
          aria-hidden="true"
          className="text-muted-foreground pointer-events-none absolute inset-0 p-3.5 text-[13px] leading-relaxed"
        >
          {props.placeholder}
        </div>
      )}
    </div>
  )
}
