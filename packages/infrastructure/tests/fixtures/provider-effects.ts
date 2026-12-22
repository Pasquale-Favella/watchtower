import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { Effect, FileSystem, Layer, Stream } from 'effect'

import type { AppConfig } from '../../src/config/app-config.js'
import type {
  ParsedProviderCall,
  Provider,
  ProviderScanContext,
  SessionParser,
} from '../../src/provider-adapters/types.js'
import { ambientAppConfig } from '../support/app-config.js'

export function withProviderFileSystem<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, Exclude<R, FileSystem.FileSystem>> {
  return effect.pipe(Effect.provide(NodeFileSystem.layer))
}

export function discoverProviderSessions(
  provider: Provider<FileSystem.FileSystem | AppConfig>,
  context?: ProviderScanContext,
  config: Layer.Layer<AppConfig> = ambientAppConfig,
) {
  return Effect.runPromise(
    provider.discoverSessionsEffect(context).pipe(Effect.provide(config), Effect.provide(NodeFileSystem.layer)),
  )
}

export function providerParserIterator(
  parser: SessionParser<FileSystem.FileSystem | AppConfig>,
  config: Layer.Layer<AppConfig> = ambientAppConfig,
): AsyncGenerator<ParsedProviderCall> {
  return (async function* () {
    yield* Stream.toAsyncIterable(parser.parseStream().pipe(Stream.provide(Layer.merge(config, NodeFileSystem.layer))))
  })()
}
