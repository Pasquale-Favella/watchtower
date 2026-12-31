import * as Schema from 'effect/Schema'

import { machineHostSchema } from './machines.js'
import { projectIdSchema, taskIdSchema } from './workspace.js'

/** `GET` says whether this browser gets notifications, `PUT` turns them on and `DELETE` off. */
export const PUSH_PATH = '/push'

const base64Url = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/), Schema.isMaxLength(200))

/** What a browser hands out when it subscribes. */
export const pushSubscriptionSchema = Schema.Struct({
  endpoint: Schema.String.check(Schema.isPattern(/^https:\/\//), Schema.isMaxLength(2_000)),
  p256dh: base64Url,
  auth: base64Url,
})
export type PushSubscription = Schema.Schema.Type<typeof pushSubscriptionSchema>

export const pushStatusSchema = Schema.Struct({ publicKey: Schema.String, subscribed: Schema.Boolean })
export type PushStatus = Schema.Schema.Type<typeof pushStatusSchema>

/** The page's query when it opens on a chat. `machine` is absent for the server's own. */
export const chatLinkSchema = Schema.Struct({
  chat: taskIdSchema,
  project: projectIdSchema,
  machine: Schema.optional(machineHostSchema),
})
export type ChatLink = Schema.Schema.Type<typeof chatLinkSchema>

export const chatLinkPath = ({ chat, project, machine }: ChatLink): string =>
  `/?${new URLSearchParams({ chat, project, ...(machine === undefined ? {} : { machine }) })}`
