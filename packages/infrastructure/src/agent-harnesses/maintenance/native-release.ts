import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import type { HarnessMaintenanceSpec } from '../harnesses/types.js'
import type { MaintenanceHost } from './host.js'
import { type LatestLookup, pathsFor } from './installation.js'

/** Release channels of native installers, whose updaters have no check mode (ADR 0048 §4). */

const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases'
const CODEX_CHANNEL = 'https://releases.openai.com/codex/channels/latest'
const REQUEST_TIMEOUT = '4 seconds'

type ReleaseFormat = Extract<LatestLookup, { _tag: 'release' }>['format']

const decodeClaudeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ autoUpdatesChannel: Schema.optional(Schema.Literals(['latest', 'stable'])) })),
)

/** The channel `claude update` follows: the user's settings, then managed settings and their drop-ins; the last file
 *  that names one wins. The updater inherits Watchtower's environment, so CLAUDE_CONFIG_DIR is read from it. */
export function claudeUpdateChannel(host: MaintenanceHost): 'latest' | 'stable' {
  const path = pathsFor(host)
  const managed =
    host.platform === 'darwin'
      ? '/Library/Application Support/ClaudeCode'
      : host.platform === 'win32'
        ? path.join(host.env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode')
        : '/etc/claude-code'
  const dropIns = path.join(managed, 'managed-settings.d')
  const files = [
    path.join(host.env.CLAUDE_CONFIG_DIR || path.join(host.homeDir, '.claude'), 'settings.json'),
    path.join(managed, 'managed-settings.json'),
    ...host
      .listDir(dropIns)
      .filter(name => name.endsWith('.json') && !name.startsWith('.'))
      .toSorted()
      .map(name => path.join(dropIns, name)),
  ]
  const channels = files.map(
    file => Option.getOrUndefined(decodeClaudeSettings(host.readText(file) ?? ''))?.autoUpdatesChannel,
  )
  return channels.findLast(channel => channel !== undefined) ?? 'latest'
}

/** Who names the latest version of a native installation. */
export function nativeLatestLookup(spec: HarnessMaintenanceSpec, host: MaintenanceHost): LatestLookup {
  switch (spec.nativeLatest) {
    case 'claude-channel':
      return { _tag: 'release', url: `${CLAUDE_RELEASES}/${claudeUpdateChannel(host)}`, format: 'version' }
    case 'codex-channel':
      return { _tag: 'release', url: CODEX_CHANNEL, format: 'rust-tag' }
    case 'npm':
      return spec.npmPackage ? { _tag: 'registry', packageName: spec.npmPackage } : { _tag: 'none' }
    case undefined:
      return { _tag: 'none' }
  }
}

const decodeRelease = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ tag_name: Schema.String })))

/** Accepts only the exact expected shape; anything else is no answer. */
export function parseRelease(body: string, format: ReleaseFormat): string | null {
  if (format === 'version') return /^\d+\.\d+\.\d+$/.exec(body.trim())?.[0] ?? null
  const release = Option.getOrUndefined(decodeRelease(body))
  return /^rust-v(\d+\.\d+\.\d+)$/.exec(release?.tag_name ?? '')?.[1] ?? null
}

/** A plain GET that says nothing about the user: no trace headers, and no redirect to another host. */
export const fetchRelease = Effect.fn('fetchRelease')(function* (url: string, format: ReleaseFormat) {
  const http = yield* HttpClient.HttpClient
  return yield* http.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(response => response.text),
    Effect.map(body => parseRelease(body, format)),
    // The deadline covers the body too: headers can arrive before the rest stalls.
    Effect.timeoutOption(REQUEST_TIMEOUT),
    Effect.map(Option.getOrNull),
    Effect.orElseSucceed(() => null),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error' }),
  )
})
