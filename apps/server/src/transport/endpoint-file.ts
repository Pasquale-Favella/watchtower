import { writeFileAtomic } from '@watchtower/infrastructure/filesystem/atomic-write'
import { SERVER_ENDPOINT_FILE, type ServerEndpointFile, serverEndpointFileSchema } from '@watchtower/shared/rpc/host'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'

const encodeEndpointFile = Schema.encodeEffect(Schema.fromJsonString(serverEndpointFileSchema))

/** Lets this user's other processes find a standalone server and connect to it (ADR 0067). */
export const publishEndpoint = Effect.fn('EndpointFile.publish')(function* (
  dataDir: string,
  endpoint: ServerEndpointFile,
) {
  const path = yield* Path.Path
  yield* writeFileAtomic(path.join(dataDir, SERVER_ENDPOINT_FILE), yield* encodeEndpointFile(endpoint), { mode: 0o600 })
})

export const withdrawEndpoint = Effect.fn('EndpointFile.withdraw')(function* (dataDir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.remove(path.join(dataDir, SERVER_ENDPOINT_FILE), { force: true })
})
