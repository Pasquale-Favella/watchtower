import type { WorkspacePullRequestError } from '@watchtower/core/ports/workspace-pull-requests'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientError from 'effect/http/HttpClientError'
import * as HttpClientRequest from 'effect/http/HttpClientRequest'
import * as Option from 'effect/Option'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { decodeForgeJson, FORGE_OUTPUT_MAX_BYTES, forgeFailure } from './process.js'

export type ForgeAuthorization =
  | { readonly _tag: 'bearer'; readonly token: Redacted.Redacted<string> }
  /** Gitea and Forgejo: `Authorization: token <value>`. */
  | { readonly _tag: 'token'; readonly token: Redacted.Redacted<string> }
  /** GitLab personal access tokens. */
  | { readonly _tag: 'private-token'; readonly token: Redacted.Redacted<string> }
  | { readonly _tag: 'basic'; readonly user: string; readonly password: Redacted.Redacted<string> }

export interface ForgeHttpRequest {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  readonly url: string
  readonly authorization: ForgeAuthorization | null
  readonly body?: unknown
  readonly accept?: string
  readonly headers?: Readonly<Record<string, string>>
  /** Statuses that are not failures besides 2xx, e.g. 404 for a lookup that may miss. */
  readonly accepted?: readonly number[]
  readonly timeout?: Duration.Duration
}

export interface ForgeHttpResponse {
  readonly status: number
  readonly text: string
  readonly headers: Readonly<Record<string, string>>
}

/** Maps a forge's HTTP status to a pull request failure. A token that is missing or rejected reads as signed out. */
export function forgeStatusFailure(status: number): WorkspacePullRequestError['code'] {
  if (status === 401) return 'unauthenticated'
  if (status === 404 || status === 410) return 'not-found'
  // 405 is a merge the forge refuses in the pull request's current state.
  if (status === 405 || status === 409 || status === 412) return 'conflict'
  if (status === 400 || status === 422) return 'invalid-request'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429 || status >= 500) return 'unavailable'
  return 'failed'
}

function authorizationHeader(authorization: ForgeAuthorization): string {
  switch (authorization._tag) {
    case 'bearer':
      return `Bearer ${Redacted.value(authorization.token)}`
    case 'token':
      return `token ${Redacted.value(authorization.token)}`
    case 'private-token':
      return Redacted.value(authorization.token)
    case 'basic':
      return `Basic ${Buffer.from(`${authorization.user}:${Redacted.value(authorization.password)}`).toString('base64')}`
  }
}

/** One HTTPS request to a forge API with bounded response size and a timeout. Credentials never reach a log. */
export const forgeHttp = Effect.fn('ForgeHttp.request')(function* (request: ForgeHttpRequest) {
  const client = yield* HttpClient.HttpClient
  const url = yield* Effect.try({ try: () => new URL(request.url), catch: () => forgeFailure('invalid-request') })
  // Tokens only travel over HTTPS; a plain-HTTP self-hosted forge is reached without one.
  const authorization = url.protocol === 'https:' ? request.authorization : null
  const headers: Record<string, string> = {
    accept: request.accept ?? 'application/json',
    'user-agent': 'watchtower-desktop',
    ...request.headers,
    ...(authorization
      ? authorization._tag === 'private-token'
        ? { 'private-token': authorizationHeader(authorization) }
        : { authorization: authorizationHeader(authorization) }
      : {}),
  }
  let outgoing = HttpClientRequest.make(request.method ?? 'GET')(url.href, { headers })
  if (request.body !== undefined) outgoing = HttpClientRequest.bodyJsonUnsafe(outgoing, request.body)
  const execution = Effect.gen(function* () {
    const response = yield* client.execute(outgoing).pipe(Effect.mapError(() => forgeFailure('unavailable')))
    const chunks: Uint8Array[] = []
    let size = 0
    // A 204 or an empty 2xx has no body stream; it reads as an empty body.
    const body = Stream.catchIf(
      response.stream,
      error => HttpClientError.isHttpClientError(error) && error.reason._tag === 'EmptyBodyError',
      () => Stream.empty,
    )
    yield* Stream.runForEach(body, chunk => {
      size += chunk.byteLength
      if (size > FORGE_OUTPUT_MAX_BYTES) return Effect.fail(forgeFailure('output-limit'))
      chunks.push(chunk)
      return Effect.void
    }).pipe(
      Effect.mapError(error => (error._tag === 'WorkspacePullRequestError' ? error : forgeFailure('unavailable'))),
    )
    const ok = (response.status >= 200 && response.status < 300) || (request.accepted ?? []).includes(response.status)
    if (!ok) return yield* forgeFailure(forgeStatusFailure(response.status))
    return {
      status: response.status,
      text: Buffer.concat(chunks).toString('utf8'),
      headers: response.headers,
    } satisfies ForgeHttpResponse
  })
  const result = yield* execution.pipe(Effect.timeoutOption(request.timeout ?? Duration.seconds(30)))
  return Option.isSome(result) ? result.value : yield* forgeFailure('timeout')
})

/** A JSON request decoded with `schema`. */
export const forgeJson = <S extends Schema.Top>(schema: S, request: ForgeHttpRequest) =>
  Effect.flatMap(forgeHttp(request), response => decodeForgeJson(schema, response.text))

/** The next page from an RFC 8288 `Link` header (GitHub, GitLab, Forgejo). */
export function nextLink(headers: Readonly<Record<string, string>>): string | null {
  const link = headers.link ?? headers.Link
  if (!link) return null
  for (const part of link.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part)
    if (match?.[1]) return match[1]
  }
  return null
}
