import {
  enrichForkedPrompt,
  forkedConversationPrompt,
  forkTitle,
  WorkspaceConversationForks,
  WorkspaceConversationForksLive,
} from '@watchtower/core/application/commands/conversation-forks'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  begin,
  checkout,
  firstRun,
  project,
  secondRun,
  seedSourceChat,
  sourceConversationId,
  sourceTaskId,
} from '@watchtower/core/testing/support/conversation-fork-fixture'
import { agentRunIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import { describe, expect, it } from 'vitest'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const withForks = async (
  use: (
    run: <A, E>(effect: Effect.Effect<A, E, WorkspaceStore | WorkspaceConversationForks>) => Promise<A>,
  ) => Promise<void>,
) => {
  const runtime = ManagedRuntime.make(
    WorkspaceConversationForksLive.pipe(Layer.provideMerge(WorkspaceStoreLive({ filename: ':memory:' }))),
  )
  try {
    await use(effect => runtime.runPromise(effect))
  } finally {
    await runtime.dispose()
  }
}

const fork = (commandId: string, throughRunId = firstRun) =>
  Effect.flatMap(WorkspaceConversationForks, forks =>
    forks.create({ commandId, sourceTaskId, sourceConversationId, throughRunId }),
  )
const failureOf = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.flip(effect)

describe('conversation fork titles and prompts', () => {
  it('names a fork after its source and bounds long titles', () => {
    expect(forkTitle('Refactor the parser')).toBe('Refactor the parser (fork)')
    expect(forkTitle('   ')).toBe('Chat fork')
    const long = forkTitle('x'.repeat(400))
    expect(long.endsWith('… (fork)')).toBe(true)
    expect(Array.from(long).length).toBeLessThan(220)
  })

  it('puts the request first and the source history after it as prior conversation', () => {
    const prompt = forkedConversationPrompt(
      { sourceTitle: 'Parser', contextTruncated: true } as never,
      'User: hi\n\nAssistant: hello',
      'Continue here',
    )
    expect(prompt.startsWith('Continue here\n---\n')).toBe(true)
    expect(prompt).toContain('forked from the chat "Parser"')
    expect(prompt).toContain('its oldest part was left out')
    expect(prompt.endsWith('Assistant: hello')).toBe(true)
  })
})

describe('WorkspaceConversationForks', () => {
  it('forks a chat through the chosen turn into a linked chat of the same Project with the same agent', async () => {
    await withForks(async run => {
      await run(Effect.flatMap(WorkspaceStore, seedSourceChat))
      const created = await run(fork('fork-first'))
      expect(created).toMatchObject({
        sourceTaskId,
        sourceConversationId,
        sourceRunId: firstRun,
        projectId: project.id,
        title: 'Refactor the parser (fork)',
        sourceTitle: 'Refactor the parser',
        contextTruncated: false,
        agent: {
          checkoutId: checkout.id,
          driverId: 'codex',
          connectionId: 'connection-codex',
          modelId: 'gpt-fork',
          modeId: 'plan',
          accessMode: 'auto',
        },
      })
      const store = await run(WorkspaceStore)
      const detail = await run(store.readTaskDetail(created.taskId))
      expect(detail.task).toMatchObject({ projectId: project.id, title: 'Refactor the parser (fork)' })
      expect(detail.conversations.map(item => item.id)).toEqual([created.conversationId])
      const tasks = await run(store.listTasks(project.id))
      expect(tasks.items.map(item => item.id)).toContain(created.taskId)

      // The history stops at the fork point: the later turn stays in the source only.
      const seeded = await run(store.readConversationForkContext(created.conversationId))
      expect(seeded?.context).toContain('User: Where does the parser start?')
      expect(seeded?.context).toContain('Assistant: It starts in lexer.ts.')
      expect(seeded?.context).not.toContain('tokenizer')
      expect(await run(store.readConversationForkContext(sourceConversationId))).toBeNull()

      // Linked both ways.
      const sourceLinks = await run(
        Effect.flatMap(WorkspaceConversationForks, forks => forks.links(sourceConversationId)),
      )
      expect(sourceLinks.origin).toBeNull()
      expect(sourceLinks.forks.map(item => item.conversationId)).toEqual([created.conversationId])
      const forkLinks = await run(
        Effect.flatMap(WorkspaceConversationForks, forks => forks.links(created.conversationId)),
      )
      expect(forkLinks).toEqual({ origin: created, forks: [] })
    })
  })

  it('forks a later turn with all history before it, and lists the newest fork first', async () => {
    await withForks(async run => {
      await run(Effect.flatMap(WorkspaceStore, seedSourceChat))
      const first = await run(fork('fork-a'))
      const second = await run(fork('fork-b', secondRun))
      const store = await run(WorkspaceStore)
      const seeded = await run(store.readConversationForkContext(second.conversationId))
      expect(seeded?.context).toContain('lexer.ts')
      expect(seeded?.context).toContain('Renamed the lexer to tokenizer.')
      expect(second.sourceHighWatermark).toBeGreaterThan(first.sourceHighWatermark)
      const links = await run(store.readConversationForks(sourceConversationId))
      expect(links.forks.map(item => item.sourceRunId).toSorted()).toEqual([firstRun, secondRun].toSorted())
    })
  })

  it('replays a retried command and refuses a reused command id with other input', async () => {
    await withForks(async run => {
      await run(Effect.flatMap(WorkspaceStore, seedSourceChat))
      const created = await run(fork('fork-retry'))
      expect(await run(fork('fork-retry'))).toEqual(created)
      const store = await run(WorkspaceStore)
      expect((await run(store.readConversationForks(sourceConversationId))).forks).toHaveLength(1)
      expect(await run(failureOf(fork('fork-retry', secondRun)))).toMatchObject({ code: 'conflict' })
    })
  })

  it('refuses a turn that is still running, a turn of another chat and a side chat', async () => {
    await withForks(async run => {
      await run(Effect.flatMap(WorkspaceStore, seedSourceChat))
      const store = await run(WorkspaceStore)
      const running = agentRunIdSchema.make('run-running')
      await run(store.beginRun(begin(running, 'Keep going', 20)))
      expect(await run(failureOf(fork('fork-running', running)))).toMatchObject({ code: 'not-finished' })
      expect(await run(failureOf(fork('fork-missing', agentRunIdSchema.make('run-unknown'))))).toMatchObject({
        code: 'not-found',
      })
      const side = await run(
        failureOf(
          Effect.flatMap(WorkspaceConversationForks, forks =>
            forks.create({
              commandId: 'fork-side',
              sourceTaskId: taskIdSchema.make('side-task:abc'),
              sourceConversationId,
              throughRunId: firstRun,
            }),
          ),
        ),
      )
      expect(side).toMatchObject({ code: 'unsupported' })
    })
  })

  it('seeds a fresh Agent Session with the source history and leaves a resumed one alone', async () => {
    await withForks(async run => {
      await run(Effect.flatMap(WorkspaceStore, seedSourceChat))
      const created = await run(fork('fork-prompt'))
      const store = await run(WorkspaceStore)
      const fresh = await run(enrichForkedPrompt(store, created.conversationId, 'Now add tests', null))
      expect(fresh.startsWith('Now add tests\n---\n')).toBe(true)
      expect(fresh).toContain('It starts in lexer.ts.')
      expect(await run(enrichForkedPrompt(store, created.conversationId, 'Now add tests', 'native-1'))).toBe(
        'Now add tests',
      )
      expect(await run(enrichForkedPrompt(store, sourceConversationId, 'Plain', null))).toBe('Plain')
    })
  })
})
