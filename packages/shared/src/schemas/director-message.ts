import * as Schema from 'effect/Schema'

import { chatMessageSenderSchema } from './chat-messages.js'

export const directorProposalIdSchema = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1)).pipe(
  Schema.brand('DirectorProposalId'),
)
export type DirectorProposalId = Schema.Schema.Type<typeof directorProposalIdSchema>

/** `user` when the user approved or ordered this message, `director` when Director sent it on its own. */
export const directorApprovalSchema = Schema.Literals(['user', 'director'])
export type DirectorApproval = Schema.Schema.Type<typeof directorApprovalSchema>

/** Recorded on the receiving chat's user message; never read from tool input. */
export const directorMessageSchema = Schema.Struct({
  proposalId: directorProposalIdSchema,
  approvedBy: directorApprovalSchema,
  /** The failed turn's own message, started again. */
  retry: Schema.optional(Schema.Boolean),
  /** The chat whose agent wrote the message of a retry; absent when the user did. */
  sender: Schema.optional(chatMessageSenderSchema),
})
export type DirectorMessage = Schema.Schema.Type<typeof directorMessageSchema>
