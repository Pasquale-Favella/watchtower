import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { externalEditorSchema } from '@/shared/schemas/external-editors.js'

export class ExternalEditorsRpcError extends Schema.TaggedError<ExternalEditorsRpcError>()('ExternalEditorsRpcError', {
  code: Schema.Literal('unavailable'),
  message: Schema.Literal('Installed editors could not be listed.'),
}) {}

/** The code editors installed on this machine. Opening a file goes through `checkout:openFile`, which owns the path. */
export const ExternalEditorsRpcGroup = RpcGroup.make(
  Rpc.make('editors:list', {
    /** `refresh` probes the machine again instead of answering from the cached detection. */
    payload: Schema.Struct({ refresh: Schema.Boolean }),
    success: Schema.Array(externalEditorSchema),
    error: ExternalEditorsRpcError,
  }),
)
