import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { externalEditorSchema } from '../schemas/external-editors.js'

export class ExternalEditorsRpcError extends Schema.TaggedError<ExternalEditorsRpcError>()('ExternalEditorsRpcError', {
  code: Schema.Literal('unavailable'),
  message: Schema.Literal('Installed editors could not be listed.'),
}) {}

/** Opening a file goes through `checkout:openFile`, which owns the path. */
export const ExternalEditorsRpcGroup = RpcGroup.make(
  Rpc.make('editors:list', {
    /** `refresh` probes the machine again instead of reading the cache. */
    payload: Schema.Struct({ refresh: Schema.Boolean }),
    success: Schema.Array(externalEditorSchema),
    error: ExternalEditorsRpcError,
  }),
)
