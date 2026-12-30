import * as NodeServices from '@effect/platform-node/NodeServices'
import { SERVER_ENDPOINT_FILE, serverEndpointFileSchema } from '@watchtower/shared/rpc/host'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'

import { publishEndpoint, withdrawEndpoint } from '../src/transport/endpoint-file.js'

const decodeEndpointFile = Schema.decodeUnknownEffect(Schema.fromJsonString(serverEndpointFileSchema))

describe('the endpoint file of a standalone server (ADR 0067)', () => {
  it.effect('is readable only by its owner while the server runs, and gone afterwards', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dataDir = yield* fs.makeTempDirectoryScoped()
      const file = path.join(dataDir, SERVER_ENDPOINT_FILE)
      const endpoint = { version: 1, pid: 42, port: 5000, token: 'app-token', appVersion: '1.0.0' } as const

      yield* publishEndpoint(dataDir, endpoint)
      expect(yield* fs.readFileString(file).pipe(Effect.flatMap(decodeEndpointFile))).toEqual(endpoint)
      if (process.platform !== 'win32') expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600)

      yield* withdrawEndpoint(dataDir)
      expect(yield* fs.exists(file)).toBe(false)
      yield* withdrawEndpoint(dataDir)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
