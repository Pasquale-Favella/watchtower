import { NodeServices } from '@effect/platform-node'
import { FileWriterLive } from '@watchtower/infrastructure/filesystem/file-writer-live'
import { CommandRunnerLive } from '@watchtower/infrastructure/process/command-runner'
import { PromptAttachments, PromptAttachmentsLive } from '@watchtower/infrastructure/workspace/prompt-attachments'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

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
