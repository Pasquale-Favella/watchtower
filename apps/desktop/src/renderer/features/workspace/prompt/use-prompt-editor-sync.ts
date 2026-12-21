import { PluginKey } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect } from 'react'

/** Plugin state of the prompt editor's Markdown decorations; a transaction meta with a boolean switches them. */
export const markdownRichTextKey = new PluginKey<boolean>('prompt-markdown-rich-text')

const PROMPT_EDITOR_CLASS =
  'text-foreground max-h-60 min-h-24 w-full overflow-y-auto rounded-t-2xl bg-transparent p-3.5 text-[13px] leading-relaxed outline-none'

export type PromptEditorAttributeInput = {
  readonly placeholder: string
  readonly describedBy?: string | undefined
  readonly controls?: string | undefined
  readonly expanded: boolean
  readonly activeDescendant?: string | undefined
}

export function editorAttributes(props: PromptEditorAttributeInput): Record<string, string> {
  return {
    class: PROMPT_EDITOR_CLASS,
    role: 'textbox',
    'aria-label': 'Prompt',
    'aria-multiline': 'true',
    'aria-autocomplete': 'list',
    'aria-placeholder': props.placeholder,
    ...(props.describedBy ? { 'aria-describedby': props.describedBy } : {}),
    ...(props.controls ? { 'aria-controls': props.controls } : {}),
    'aria-expanded': String(props.expanded),
    ...(props.activeDescendant ? { 'aria-activedescendant': props.activeDescendant } : {}),
  }
}

/**
 * Copies each committed value into a ref the editor's own callbacks and the imperative handle read. Layout timing
 * keeps the ref current before passive effects of the same commit run.
 */
export function usePromptEditorRefSync<T>(ref: RefObject<T>, value: T): void {
  useLayoutEffect(() => {
    ref.current = value
  }, [ref, value])
}

/** The controlled value of the prompt editor and the token catalog its document is built from. */
export type PromptEditorValueInput<Skill, Attachment> = {
  readonly value: string
  readonly skills: readonly Skill[]
  readonly commands: readonly string[]
  readonly attachments: readonly Attachment[]
  readonly hideFileMentions?: boolean | undefined
  readonly connectionIds?: readonly string[] | undefined
}

/**
 * Writes the controlled value into the editor after each commit that changes it or its catalog: a draft the parent
 * cleared or restored, or a skill list that arrived later. Typing round-trips through `onChange` and comes back
 * equal, so `write` only touches the document when it differs. `write` always sees the latest render.
 */
export function usePromptEditorValueSync<Skill, Attachment>(
  editor: Editor | null,
  input: PromptEditorValueInput<Skill, Attachment>,
  write: (editor: Editor | null, input: PromptEditorValueInput<Skill, Attachment>) => void,
): void {
  const { value, skills, commands, attachments, hideFileMentions, connectionIds } = input
  const writeValue = useEffectEvent(write)
  useEffect(() => {
    writeValue(editor, { value, skills, commands, attachments, hideFileMentions, connectionIds })
  }, [editor, value, skills, commands, attachments, hideFileMentions, connectionIds])
}

/** Keeps the editable element's ARIA attributes in step with the props that describe it. */
export function usePromptEditorAttributes(editor: Editor | null, attributes: PromptEditorAttributeInput): void {
  const { placeholder, describedBy, controls, expanded, activeDescendant } = attributes
  useEffect(() => {
    editor?.view.setProps({
      attributes: editorAttributes({ placeholder, describedBy, controls, expanded, activeDescendant }),
    })
  }, [editor, activeDescendant, controls, describedBy, expanded, placeholder])
}

/** Switches the Markdown decorations before paint, so toggling rich text never flashes the other rendering. */
export function usePromptEditorRichText(editor: Editor | null, richText: boolean): void {
  useLayoutEffect(() => {
    editor?.view.dispatch(editor.state.tr.setMeta(markdownRichTextKey, richText))
  }, [editor, richText])
}
