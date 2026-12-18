import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
  enrichForkedPrompt,
  WorkspaceConversationForks,
  WorkspaceConversationForksLive,
} from '@watchtower/core/application/commands/conversation-forks'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  firstRun,
  project,
  seedSourceChat,
  sourceConversationId,
  sourceTaskId,
} from '@watchtower/core/testing/support/conversation-fork-fixture'
import { conversationIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import { externalDependencies } from '@watchtower/test-support/esbuild'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { WorkspaceWorkerStoreLive } from '@/platform/electron/workers/workspace/client.js'

let fixtureDirectory = ''
let workerPath = ''

beforeAll(async () => {
  const buildCache = resolve('node_modules/.cache')
  await mkdir(buildCache, { recursive: true })
  fixtureDirectory = await mkdtemp(join(buildCache, 'watchtower-conversation-forks-'))
  workerPath = join(fixtureDirectory, 'workspace-worker.mjs')
  await build({
    entryPoints: [resolve('src/platform/electron/workers/workspace/entry.ts')],
    outfile: workerPath,
    bundle: true,
    plugins: [externalDependencies],
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  })
}, 60_000)

afterAll(async () => {
  if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true })
})

const withWorker = async (
  filename: string,
  use: (
    run: <A, E>(effect: Effect.Effect<A, E, WorkspaceStore | WorkspaceConversationForks>) => Promise<A>,
  ) => Promise<void>,
) => {
  const runtime = ManagedRuntime.make(
    WorkspaceConversationForksLive.pipe(Layer.provideMerge(WorkspaceWorkerStoreLive({ filename, workerPath }))),
  )
  try {
    await use(effect => runtime.runPromise(effect))
  } finally {
    await runtime.dispose()
  }
}

describe('conversation forks through the workspace worker', () => {
  it('creates a fork over worker RPC, and its links and history survive a restart', async () => {
    const filename = join(fixtureDirectory, 'workspace.db')
    let created: { readonly taskId: string; readonly conversationId: string } | undefined
    await withWorker(filename, async run => {
      await run(Effect.flatMap(WorkspaceStore, seedSourceChat))
      const fork = await run(
        Effect.flatMap(WorkspaceConversationForks, forks =>
          forks.create({ commandId: 'fork-worker', sourceTaskId, sourceConversationId, throughRunId: firstRun }),
        ),
      )
      created = fork
      expect(fork).toMatchObject({ projectId: project.id, sourceRunId: firstRun, title: 'Refactor the parser (fork)' })
      // A retried command crosses the worker again and replays the stored fork.
      const retried = await run(
        Effect.flatMap(WorkspaceConversationForks, forks =>
          forks.create({ commandId: 'fork-worker', sourceTaskId, sourceConversationId, throughRunId: firstRun }),
        ),
      )
      expect(retried).toEqual(fork)
    })
    await withWorker(filename, async run => {
      if (!created) throw new Error('The fork was not created')
      const store = await run(WorkspaceStore)
      const detail = await run(store.readTaskDetail(taskIdSchema.make(created.taskId)))
      expect(detail.conversations.map(item => item.id)).toEqual([created.conversationId])
      const links = await run(store.readConversationForks(sourceConversationId))
      expect(links.forks.map(item => item.conversationId)).toEqual([created.conversationId])
      const origin = await run(store.readConversationForks(conversationIdSchema.make(created.conversationId)))
      expect(origin.origin?.sourceConversationId).toBe(sourceConversationId)
      const prompt = await run(
        enrichForkedPrompt(store, conversationIdSchema.make(created.conversationId), 'Continue', null),
      )
      expect(prompt).toContain('It starts in lexer.ts.')
      expect(prompt).not.toContain('tokenizer')
    })
  }, 60_000)
})
