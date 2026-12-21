import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'
import * as Struct from 'effect/Struct'

import { CheckoutInspectionError } from '@watchtower/core/ports/checkout-inspection'
import * as Inspection from '@watchtower/shared/schemas/checkout-inspection'

const root = { root: Schema.String }
const path = { ...root, path: Inspection.checkoutFilePathSchema }
const fileOptions = { includeIgnored: Schema.optional(Schema.Boolean), directory: Schema.optional(Schema.Boolean) }

/** Internal transport. Main resolves a registered checkout before sending its canonical path. */
export const CheckoutWorkerRpc = RpcGroup.make(
  Rpc.make('inspect:diff', {
    payload: { ...root, source: Inspection.diffSourceSelectorSchema },
    success: Inspection.diffSourceSchema,
    error: CheckoutInspectionError,
  }),
  Rpc.make('inspect:patch', {
    payload: {
      ...root,
      request: Inspection.filePatchRequestSchema.mapFields(Struct.omit(['projectId', 'checkoutId'])),
    },
    success: Inspection.filePatchSchema,
    error: CheckoutInspectionError,
  }),
  Rpc.make('inspect:branches', {
    payload: root,
    success: Inspection.checkoutBranchListSchema,
    error: CheckoutInspectionError,
  }),
  Rpc.make('inspect:commits', {
    payload: root,
    success: Inspection.checkoutCommitListSchema,
    error: CheckoutInspectionError,
  }),
  Rpc.make('inspect:entries', {
    payload: { ...root, path: Inspection.checkoutDirectoryPathSchema, ...fileOptions },
    success: Inspection.directoryListingSchema,
    error: CheckoutInspectionError,
  }),
  Rpc.make('inspect:read', {
    payload: { ...path, ...fileOptions },
    success: Inspection.fileContentSchema,
    error: CheckoutInspectionError,
  }),
  Rpc.make('inspect:write', {
    payload: Inspection.writeFileRequestSchema.mapFields(fields => ({
      ...Struct.omit(fields, ['projectId', 'checkoutId']),
      ...root,
      ...fileOptions,
    })),
    success: Inspection.fileContentSchema,
    error: CheckoutInspectionError,
  }),
)
