import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'

import { writeFileAtomic } from '@watchtower/infrastructure/filesystem/atomic-write'
import { PairedBrowsersRpcError } from '@watchtower/shared/rpc/paired-browsers'
import {
  MAX_BROWSERS,
  type PairedBrowser,
  pairedBrowserSchema,
  type PairingCode,
} from '@watchtower/shared/schemas/paired-browsers'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

const storedBrowserSchema = Schema.Struct({
  ...pairedBrowserSchema.fields,
  tokenHash: Schema.String,
  keyHash: Schema.String,
})
type StoredBrowser = Schema.Schema.Type<typeof storedBrowserSchema>
const browsersFileSchema = Schema.Struct({ version: Schema.Literal(1), browsers: Schema.Array(storedBrowserSchema) })
const decodeBrowsersFile = Schema.decodeUnknownEffect(Schema.fromJsonString(browsersFileSchema))
const encodeBrowsersFile = Schema.encodeEffect(Schema.fromJsonString(browsersFileSchema))

/** No letters or digits that look alike. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 8
const CODE_LIFETIME = Duration.minutes(10)
/** Ends guessing long before it could work. */
const MAX_WRONG_CODES = 10
const DEFAULT_NAME = 'Browser'

const hashOf = (token: string): string => createHash('sha256').update(token).digest('base64url')
const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** What a browser gets when it is paired. */
export interface BrowserSecrets {
  /** For the cookie, which the browser also sends to every other port of this host. */
  readonly token: string
  /** For the page's own storage, which no other port can read. */
  readonly key: string
}

export class PairedBrowsers extends Context.Service<
  PairedBrowsers,
  {
    readonly list: Effect.Effect<readonly PairedBrowser[]>
    readonly pair: Effect.Effect<PairingCode, PairedBrowsersRpcError>
    readonly remove: (id: string) => Effect.Effect<void, PairedBrowsersRpcError>
    /** None when the code is wrong or too old. A code works once. */
    readonly redeem: (
      code: string,
      name: string,
    ) => Effect.Effect<Option.Option<BrowserSecrets>, PairedBrowsersRpcError>
    /** Enough for the app's own files, which hold no data. */
    readonly recognizes: (token: string) => Effect.Effect<boolean>
    readonly authenticate: (secrets: BrowserSecrets) => Effect.Effect<Option.Option<PairedBrowser>>
    /** Completes when the browser is removed. */
    readonly removed: (id: string) => Effect.Effect<void>
  }
>()('watchtower/server/PairedBrowsers') {}

export const PairedBrowsersLive = (file: string) =>
  Layer.effect(
    PairedBrowsers,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const gate = yield* Semaphore.make(1)
      const stored = yield* fs.readFileString(file).pipe(
        Effect.flatMap(decodeBrowsersFile),
        Effect.map(content => content.browsers),
        Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed([])),
        Effect.tapError(() => Effect.logWarning('browsers.load.failed')),
        Effect.orElseSucceed((): readonly StoredBrowser[] => []),
      )
      const browsers = yield* SubscriptionRef.make(stored)
      let pending: { readonly code: string; readonly expiresAt: number; wrong: number } | undefined

      const replace = (next: readonly StoredBrowser[]) =>
        encodeBrowsersFile({ version: 1, browsers: next }).pipe(
          Effect.flatMap(json => writeFileAtomic(file, json, { mode: 0o600 })),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.mapError(() => new PairedBrowsersRpcError({ code: 'storage-failed' })),
          Effect.andThen(SubscriptionRef.set(browsers, next)),
        )
      const publicBrowser = ({ id, name, pairedAt }: StoredBrowser): PairedBrowser => ({ id, name, pairedAt })

      const isTokenOf = (token: string) => {
        const hash = hashOf(token)
        return (browser: StoredBrowser) => same(browser.tokenHash, hash)
      }

      return PairedBrowsers.of({
        list: Effect.map(SubscriptionRef.get(browsers), list => list.map(publicBrowser)),
        pair: Effect.gen(function* () {
          if ((yield* SubscriptionRef.get(browsers)).length >= MAX_BROWSERS)
            return yield* new PairedBrowsersRpcError({ code: 'too-many' })
          const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(
            '',
          )
          const expiresAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(CODE_LIFETIME)
          pending = { code, expiresAt, wrong: 0 }
          return { code, expiresAt: new Date(expiresAt).toISOString() }
        }).pipe(gate.withPermit),
        remove: Effect.fn('PairedBrowsers.remove')(function* (id) {
          yield* replace((yield* SubscriptionRef.get(browsers)).filter(browser => browser.id !== id))
        }, gate.withPermit),
        redeem: Effect.fn('PairedBrowsers.redeem')(function* (code, name) {
          const now = yield* Clock.currentTimeMillis
          if (!pending || pending.expiresAt <= now) return Option.none()
          if (!same(code.replace(/[\s-]/g, '').toUpperCase(), pending.code)) {
            pending.wrong += 1
            if (pending.wrong >= MAX_WRONG_CODES) pending = undefined
            return Option.none()
          }
          const secrets = { token: randomBytes(32).toString('base64url'), key: randomBytes(32).toString('base64url') }
          const browser: StoredBrowser = {
            id: randomUUID(),
            name: name.trim().slice(0, 80) || DEFAULT_NAME,
            pairedAt: new Date(now).toISOString(),
            tokenHash: hashOf(secrets.token),
            keyHash: hashOf(secrets.key),
          }
          yield* replace([...(yield* SubscriptionRef.get(browsers)), browser])
          pending = undefined
          return Option.some(secrets)
        }, gate.withPermit),
        recognizes: token => Effect.map(SubscriptionRef.get(browsers), list => list.some(isTokenOf(token))),
        authenticate: ({ token, key }) =>
          Effect.map(SubscriptionRef.get(browsers), list => {
            const browser = list.find(isTokenOf(token))
            return browser && same(browser.keyHash, hashOf(key)) ? Option.some(publicBrowser(browser)) : Option.none()
          }),
        removed: id =>
          SubscriptionRef.changes(browsers).pipe(
            Stream.filter(list => !list.some(browser => browser.id === id)),
            Stream.runHead,
            Effect.asVoid,
          ),
      })
    }),
  )
