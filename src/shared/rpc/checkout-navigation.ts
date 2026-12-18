import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { checkoutFilePathSchema, checkoutScopeSchema } from '@/shared/schemas/checkout-inspection.js'
import { editorPositionSchema, EXTERNAL_EDITOR_IDS } from '@/shared/schemas/external-editors.js'

/** A detected code editor, or `system` for the operating system's default app for the file type. */
export const checkoutEditorSchema = Schema.Literals([...EXTERNAL_EDITOR_IDS, 'system'])
export type CheckoutEditor = Schema.Schema.Type<typeof checkoutEditorSchema>
export const checkoutNavigationPathSchema = Schema.Struct({
  ...checkoutScopeSchema.fields,
  path: checkoutFilePathSchema,
})
export const checkoutOpenFileSchema = Schema.Struct({
  ...checkoutNavigationPathSchema.fields,
  editor: Schema.optional(checkoutEditorSchema),
  ...editorPositionSchema.fields,
})
export type CheckoutNavigationPath = Schema.Schema.Type<typeof checkoutNavigationPathSchema>
export type CheckoutOpenFile = Schema.Schema.Type<typeof checkoutOpenFileSchema>

export const checkoutNavigationMessages = {
  unavailable: 'The checkout is unavailable.',
  'outside-checkout': 'The file must stay inside the checkout.',
  'not-found': 'The file was not found in the checkout.',
  'choose-editor': 'Choose a code editor to open this file.',
  'editor-not-installed': 'The selected editor is no longer installed. Choose another editor.',
  'unsupported-path': 'The selected editor cannot open this file path.',
  failed: 'Could not open the file. Check that the selected editor is installed.',
  'save-failed': 'Could not save a copy of the file. Choose another destination and retry.',
} as const
export class CheckoutNavigationError extends Schema.TaggedError<CheckoutNavigationError>()('CheckoutNavigationError', {
  code: Schema.Literals([
    'unavailable',
    'outside-checkout',
    'not-found',
    'choose-editor',
    'editor-not-installed',
    'unsupported-path',
    'failed',
    'save-failed',
  ]),
  message: Schema.Literals(Object.values(checkoutNavigationMessages)),
}) {}

export const CheckoutNavigationRpcGroup = RpcGroup.make(
  Rpc.make('checkout:downloadFile', {
    payload: checkoutNavigationPathSchema,
    success: Schema.Boolean,
    error: CheckoutNavigationError,
  }),
  Rpc.make('checkout:openFile', {
    payload: checkoutOpenFileSchema,
    success: Schema.Void,
    error: CheckoutNavigationError,
  }),
  Rpc.make('checkout:revealFile', {
    payload: checkoutNavigationPathSchema,
    success: Schema.Void,
    error: CheckoutNavigationError,
  }),
)
