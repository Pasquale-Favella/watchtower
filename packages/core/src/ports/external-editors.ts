import {
  type EditorPosition,
  type ExternalEditor,
  type ExternalEditorId,
  externalEditorIdSchema,
} from '@watchtower/shared/schemas/external-editors'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

const externalEditorMessages = {
  'not-installed': 'The editor is not installed on this machine.',
  'unsupported-path': 'The editor cannot open this path.',
  'launch-failed': 'The editor could not be started.',
} as const

/** The message is fixed per code; the spawn failure stays in `cause`. */
export class ExternalEditorError extends Schema.TaggedError<ExternalEditorError>()('ExternalEditorError', {
  code: Schema.Literals(['not-installed', 'unsupported-path', 'launch-failed']),
  editor: externalEditorIdSchema,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return externalEditorMessages[this.code]
  }
}

/** `path` is absolute; the position is used only by editors that support one. */
export interface ExternalEditorTarget extends EditorPosition {
  readonly path: string
}

/** Detection never starts a process and is cached until a caller asks for a refresh. */
export class ExternalEditors extends Context.Service<
  ExternalEditors,
  {
    readonly list: (options?: { readonly refresh?: boolean }) => Effect.Effect<ReadonlyArray<ExternalEditor>>
    /** Detects again once when the editor is not in the cached list. */
    readonly open: (editor: ExternalEditorId, target: ExternalEditorTarget) => Effect.Effect<void, ExternalEditorError>
  }
>()('watchtower/editors/ExternalEditors') {}
