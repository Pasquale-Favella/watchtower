import * as Schema from 'effect/Schema'

/** In preference order for a first open. */
export const EXTERNAL_EDITOR_IDS = [
  'vscode',
  'cursor',
  'windsurf',
  'vscode-insiders',
  'vscodium',
  'zed',
  'sublime-text',
  'intellij-idea',
  'webstorm',
  'pycharm',
  'goland',
  'phpstorm',
  'rider',
  'clion',
  'rubymine',
  'rustrover',
  'datagrip',
  'xcode',
  'notepad-plus-plus',
] as const

export const externalEditorIdSchema = Schema.Literals(EXTERNAL_EDITOR_IDS)
export type ExternalEditorId = Schema.Schema.Type<typeof externalEditorIdSchema>

/** JetBrains IDEs without their own mark share the JetBrains one. */
export const externalEditorIconSchema = Schema.Literals([
  'vscode',
  'vscode-insiders',
  'cursor',
  'windsurf',
  'vscodium',
  'zed',
  'sublime-text',
  'intellij-idea',
  'webstorm',
  'pycharm',
  'goland',
  'phpstorm',
  'rider',
  'clion',
  'rubymine',
  'datagrip',
  'jetbrains',
  'xcode',
  'notepad-plus-plus',
])
export type ExternalEditorIcon = Schema.Schema.Type<typeof externalEditorIconSchema>

/** Renderer-safe: the executable path stays in main. */
export const externalEditorSchema = Schema.Struct({
  id: externalEditorIdSchema,
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  icon: externalEditorIconSchema,
})
export type ExternalEditor = Schema.Schema.Type<typeof externalEditorSchema>

const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(10_000_000))

/** 1-based. */
export const editorPositionSchema = Schema.Struct({
  line: Schema.optional(position),
  column: Schema.optional(position),
})
export type EditorPosition = Schema.Schema.Type<typeof editorPositionSchema>
