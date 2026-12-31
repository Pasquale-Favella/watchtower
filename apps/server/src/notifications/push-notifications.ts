import { createHash } from 'node:crypto'

import { writeFileAtomic } from '@watchtower/infrastructure/filesystem/atomic-write'
import { PairedBrowsersRpcError } from '@watchtower/shared/rpc/paired-browsers'
import { type PushStatus, type PushSubscription, pushSubscriptionSchema } from '@watchtower/shared/schemas/push'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientRequest from 'effect/http/HttpClientRequest'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { PairedBrowsers } from '../web/paired-browsers.js'
import { encryptPush, makePushKeys, pushAuthorization } from './web-push.js'

const pushFileSchema = Schema.Struct({
  version: Schema.Literal(1),
  keys: Schema.Struct({ publicKey: Schema.String, privateKey: Schema.String }),
  subscriptions: Schema.Array(Schema.Struct({ browserId: Schema.String, ...pushSubscriptionSchema.fields })),
})
type PushFile = Schema.Schema.Type<typeof pushFileSchema>
const decodePushFile = Schema.decodeUnknownEffect(Schema.fromJsonString(pushFileSchema))
const encodePushFile = Schema.encodeEffect(Schema.fromJsonString(pushFileSchema))

const SEND_TIMEOUT = '10 seconds'
/** How long a push service keeps a message for a phone that is off. */
const MESSAGE_LIFETIME_SECONDS = 12 * 60 * 60

export interface PushMessage {
  readonly title: string
  readonly body: string
  /** A newer message with the same tag replaces the older one. */
  readonly tag: string
  readonly url: string
}

export class PushNotifications extends Context.Service<
  PushNotifications,
  {
    readonly status: (browserId: string) => Effect.Effect<PushStatus>
    readonly subscribe: (
      browserId: string,
      subscription: PushSubscription,
    ) => Effect.Effect<void, PairedBrowsersRpcError>
    readonly unsubscribe: (browserId: string) => Effect.Effect<void, PairedBrowsersRpcError>
    /** Whether anyone would get a message. */
    readonly wanted: Stream.Stream<boolean>
    readonly send: (message: PushMessage) => Effect.Effect<void>
  }
>()('watchtower/server/PushNotifications') {}

export const PushNotificationsLive = (file: string) =>
  Layer.effect(
    PushNotifications,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const http = yield* HttpClient.HttpClient
      const browsers = yield* PairedBrowsers
      const gate = yield* Semaphore.make(1)
      const empty = (): PushFile => ({ version: 1, keys: makePushKeys(), subscriptions: [] })
      // Lost keys only mean that each browser turns notifications on again.
      const stored = yield* fs.readFileString(file).pipe(
        Effect.flatMap(decodePushFile),
        Effect.catchReason('PlatformError', 'NotFound', () => Effect.sync(empty)),
        Effect.tapError(() => Effect.logWarning('notifications.load.failed')),
        Effect.orElseSucceed(empty),
      )
      const state = yield* SubscriptionRef.make(stored)

      const replace = Effect.fn('PushNotifications.replace')(function* (
        change: (subscriptions: PushFile['subscriptions']) => PushFile['subscriptions'],
      ) {
        const current = yield* SubscriptionRef.get(state)
        const paired = new Set((yield* browsers.list).map(browser => browser.id))
        const next = {
          ...current,
          subscriptions: change(current.subscriptions).filter(item => paired.has(item.browserId)),
        }
        yield* encodePushFile(next).pipe(
          Effect.flatMap(json => writeFileAtomic(file, json, { mode: 0o600 })),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.mapError(() => new PairedBrowsersRpcError({ code: 'storage-failed' })),
        )
        yield* SubscriptionRef.set(state, next)
      }, gate.withPermit)
      const unsubscribe = (browserId: string) =>
        replace(subscriptions => subscriptions.filter(item => item.browserId !== browserId))

      const deliver = Effect.fn('PushNotifications.deliver')(
        function* (subscription: PushFile['subscriptions'][number], message: PushMessage) {
          const { keys } = yield* SubscriptionRef.get(state)
          const now = Math.floor((yield* Clock.currentTimeMillis) / 1_000)
          const request = yield* Effect.try(() =>
            HttpClientRequest.post(subscription.endpoint).pipe(
              HttpClientRequest.setHeaders({
                authorization: pushAuthorization(subscription.endpoint, keys, now),
                'content-encoding': 'aes128gcm',
                ttl: String(MESSAGE_LIFETIME_SECONDS),
                urgency: 'high',
                topic: createHash('sha256').update(message.tag).digest('base64url').slice(0, 32),
              }),
              HttpClientRequest.bodyUint8Array(
                encryptPush(JSON.stringify(message), subscription),
                'application/octet-stream',
              ),
            ),
          )
          const { status } = yield* http.execute(request)
          // The browser withdrew this subscription, and may have made another since.
          if (status === 404 || status === 410)
            return yield* replace(items => items.filter(item => item.endpoint !== subscription.endpoint))
          if (status >= 300)
            yield* Effect.logWarning('notifications.refused').pipe(Effect.annotateLogs({ code: String(status) }))
        },
        Effect.timeout(SEND_TIMEOUT),
        Effect.catchCause(() => Effect.logWarning('notifications.send.failed')),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error' }),
      )

      const listening = Effect.gen(function* () {
        const { subscriptions } = yield* SubscriptionRef.get(state)
        const paired = new Set((yield* browsers.list).map(browser => browser.id))
        return subscriptions.filter(item => paired.has(item.browserId))
      })

      return PushNotifications.of({
        status: browserId =>
          Effect.map(SubscriptionRef.get(state), ({ keys, subscriptions }) => ({
            publicKey: keys.publicKey,
            subscribed: subscriptions.some(item => item.browserId === browserId),
          })),
        subscribe: (browserId, subscription) =>
          replace(subscriptions => [
            // One device paired twice still gets each message once.
            ...subscriptions.filter(item => item.browserId !== browserId && item.endpoint !== subscription.endpoint),
            { browserId, ...subscription },
          ]),
        unsubscribe,
        wanted: SubscriptionRef.changes(state).pipe(
          Stream.map(({ subscriptions }) => subscriptions.length > 0),
          Stream.changes,
        ),
        send: message =>
          Effect.flatMap(listening, subscriptions =>
            Effect.forEach(subscriptions, subscription => deliver(subscription, message), {
              concurrency: 4,
              discard: true,
            }),
          ),
      })
    }),
  )
