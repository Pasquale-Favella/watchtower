import * as Effect from 'effect/Effect'

import { readSessionFileEffect } from '../../src/ingestion/fs-utils.js'

export function readSessionFileForTest(filePath: string, encoding?: BufferEncoding): Promise<string | null> {
  return Effect.runPromise(readSessionFileEffect(filePath, encoding))
}
