import { isScanAbortedError, type ScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'

import type { AppConfig } from '../config/app-config.js'
import { fileErrorCode, reportProviderIssue } from '../ingestion/file-errors.js'
import { claude } from './claude.js'
import { cline } from './cline.js'
import { codebuff } from './codebuff.js'
import { codewhale } from './codewhale.js'
import { codex } from './codex.js'
import { copilot } from './copilot.js'
import { devin } from './devin.js'
import { droid } from './droid.js'
import { gemini } from './gemini.js'
import { grok } from './grok.js'
import { hermes } from './hermes.js'
import { ibmBob } from './ibm-bob.js'
import { kiloCode } from './kilo-code.js'
import { kimi } from './kimi.js'
import { kimicode } from './kimicode.js'
import { kiro } from './kiro.js'
import { lingtaiTui } from './lingtai-tui.js'
import { mistralVibe } from './mistral-vibe.js'
import { mux } from './mux.js'
import { openDesign } from './open-design.js'
import { openclaw } from './openclaw.js'
import { omp, pi } from './pi.js'
import { quickdesk } from './quickdesk.js'
import { qwen } from './qwen.js'
import { rooCode } from './roo-code.js'
import type { DiscoverableProvider, Provider, ProviderScanContext, SessionSource } from './types.js'
import { zerostack } from './zerostack.js'

export type ScanProviderServices = FileSystem.FileSystem | AppConfig

type OptionalProvider = { readonly name: string; readonly load: () => Promise<Provider<ScanProviderServices>> }

// The promise itself is cached, so concurrent lookups share one import and a failed one counts as absent for the
// process lifetime.
const optionalProviders: ReadonlyArray<
  OptionalProvider & { promise?: Promise<Provider<ScanProviderServices> | null> }
> = [
  {
    name: 'antigravity',
    load: async () => (await import('./antigravity.js')).antigravity,
  },
  { name: 'forge', load: async () => (await import('./forge.js')).forge },
  { name: 'goose', load: async () => (await import('./goose.js')).goose },
  { name: 'cursor', load: async () => (await import('./cursor.js')).cursor },
  { name: 'opencode', load: async () => (await import('./opencode.js')).opencode },
  {
    name: 'cursor-agent',
    load: async () => (await import('./cursor-agent.js')).cursor_agent,
  },
  { name: 'crush', load: async () => (await import('./crush.js')).crush },
  { name: 'warp', load: async () => (await import('./warp.js')).warp },
  {
    name: 'vercel-gateway',
    load: async () => (await import('./vercel-gateway.js')).vercelGateway,
  },
  { name: 'zcode', load: async () => (await import('./zcode.js')).zcode },
  { name: 'zed', load: async () => (await import('./zed.js')).zed },
]

const coreProviders: DiscoverableProvider<ScanProviderServices>[] = [
  claude,
  cline,
  codewhale,
  codebuff,
  codex,
  copilot,
  devin,
  droid,
  gemini,
  hermes,
  ibmBob,
  kiloCode,
  kiro,
  kimi,
  kimicode,
  lingtaiTui,
  mistralVibe,
  mux,
  openclaw,
  openDesign,
  pi,
  omp,
  qwen,
  quickdesk,
  rooCode,
  zerostack,
  grok,
]

// Lazy, so importing this module does not need every provider object to be defined.
let allProviderNamesCache: string[] | undefined
export function allProviderNames(): readonly string[] {
  allProviderNamesCache ??= [...coreProviders.map(p => p.name), ...optionalProviders.map(p => p.name)].sort()
  return allProviderNamesCache
}

function loadOptionalProvider(
  entry: (typeof optionalProviders)[number],
): Promise<Provider<ScanProviderServices> | null> {
  entry.promise ??= Promise.resolve()
    .then(entry.load)
    .catch(() => null)
  return entry.promise
}

function loadOptionalProviderEffect(
  entry: (typeof optionalProviders)[number],
): Effect.Effect<Provider<ScanProviderServices> | null, Error> {
  return runOwnedProviderImport(() => loadOptionalProvider(entry)).pipe(
    Effect.mapError(cause => (cause instanceof Error ? cause : new Error(String(cause)))),
  )
}

export const providers = coreProviders

type DiscoveryContext = ProviderScanContext

/** The import settles before an interruption completes. */
function runOwnedProviderImport<A>(start: () => Promise<A>): Effect.Effect<A, unknown> {
  return Effect.uninterruptible(Effect.tryPromise({ try: start, catch: cause => cause }))
}

export const getAllProvidersEffect = Effect.fnUntraced(function* (): Effect.fn.Return<
  DiscoverableProvider<ScanProviderServices>[],
  Error
> {
  const optional = yield* Effect.all(
    optionalProviders.map(entry => loadOptionalProviderEffect(entry)),
    {
      concurrency: 'unbounded',
    },
  )
  return [
    ...coreProviders,
    ...optional.filter((provider): provider is Provider<ScanProviderServices> => provider !== null),
  ]
})

// A provider that fails on a corrupt or unexpected file must never blank the others.
const warnedDiscoveryFailures = new Set<string>()
export const safeDiscoverSessionsEffect = Effect.fnUntraced(function* (
  provider: DiscoverableProvider<ScanProviderServices>,
  context: DiscoveryContext = {},
): Effect.fn.Return<SessionSource[], ScanAbortedError, AppConfig | FileSystem.FileSystem> {
  const discovered = yield* Effect.result(provider.discoverSessionsEffect(context))
  if (discovered._tag === 'Success') return discovered.success
  if (isScanAbortedError(discovered.failure)) return yield* Effect.fail(discovered.failure)
  if (!warnedDiscoveryFailures.has(provider.name)) {
    warnedDiscoveryFailures.add(provider.name)
    yield* Effect.sync(() => reportProviderIssue(provider.name, fileErrorCode(discovered.failure, 'discovery-failed')))
  }
  return []
})

export const discoverAllSessionsEffect = Effect.fnUntraced(function* (
  providerFilter?: string,
  providerList?: DiscoverableProvider<ScanProviderServices>[],
  context: DiscoveryContext = {},
): Effect.fn.Return<SessionSource[], Error, AppConfig | FileSystem.FileSystem> {
  const allProviders = providerList ?? (yield* getAllProvidersEffect())
  const filtered =
    providerFilter && providerFilter !== 'all' ? allProviders.filter(p => p.name === providerFilter) : allProviders
  const all: SessionSource[] = []
  for (const provider of filtered) {
    const sessions = yield* safeDiscoverSessionsEffect(provider, context)
    all.push(...sessions)
  }
  return all
})

export const getProviderEffect = Effect.fnUntraced(function* (
  name: string,
): Effect.fn.Return<DiscoverableProvider<ScanProviderServices> | undefined, Error> {
  const optional = optionalProviders.find(provider => provider.name === name)
  if (optional) {
    const provider = yield* loadOptionalProviderEffect(optional)
    return provider ?? undefined
  }
  return coreProviders.find(provider => provider.name === name)
})
