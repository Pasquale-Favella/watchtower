import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { Effect, FileSystem, Layer, Stream } from 'effect'

import type { AppConfig } from '../../src/infrastructure/config/app-config.js'
import type {
  ParsedProviderCall,
  Provider,
  ProviderScanContext,
  SessionParser,
} from '../../src/infrastructure/provider-adapters/types.js'
import { ambientAppConfig } from '../support/app-config.js'

/** Supply the platform selected by standalone provider tests, preserving other requirements. */
export function withProviderFileSystem<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, Exclude<R, FileSystem.FileSystem>> {
  return effect.pipe(Effect.provide(NodeFileSystem.layer))
}

/** Run native provider discovery at the test boundary with the production AppConfig (or the one given). */
export function discoverProviderSessions(
  provider: Provider<FileSystem.FileSystem | AppConfig>,
  context?: ProviderScanContext,
  config: Layer.Layer<AppConfig> = ambientAppConfig,
) {
  return Effect.runPromise(
    provider.discoverSessionsEffect(context).pipe(Effect.provide(config), Effect.provide(NodeFileSystem.layer)),
  )
}

/** Adapt a native parser stream to an iterator for tests that exercise pull behavior. */
export function providerParserIterator(
  parser: SessionParser<FileSystem.FileSystem | AppConfig>,
  config: Layer.Layer<AppConfig> = ambientAppConfig,
): AsyncGenerator<ParsedProviderCall> {
  return (async function* () {
    yield* Stream.toAsyncIterable(parser.parseStream().pipe(Stream.provide(Layer.merge(config, NodeFileSystem.layer))))
  })()
}
