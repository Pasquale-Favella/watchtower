import { NodeServices } from '@effect/platform-node'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { FileWriterLive } from '../../src/infrastructure/filesystem/file-writer-live.js'
import { CommandRunnerLive } from '../../src/infrastructure/process/command-runner.js'
import { PromptAttachments, PromptAttachmentsLive } from '../../src/infrastructure/workspace/prompt-attachments.js'

/** The live prompt attachment store over the Node platform, keeping its snapshots in `directory`. */
export const promptAttachmentStore = (directory: string) =>
  Effect.gen(function* () {
    return yield* PromptAttachments
  }).pipe(
    Effect.provide(
      PromptAttachmentsLive(directory).pipe(
        Layer.provide(Layer.mergeAll(FileWriterLive, CommandRunnerLive)),
        Layer.provide(NodeServices.layer),
      ),
    ),
  )
