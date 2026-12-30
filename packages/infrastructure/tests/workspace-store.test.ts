import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import * as Sqlite from '@effect/sql-sqlite-node'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type {
  BeginRunCommand,
  WorkspacePayloadPage,
  WorkspaceStoreError,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as SqlClient from 'effect/sql/SqlClient'
import { describe, expect, it } from 'vitest'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

type RunEffect = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>

const project = {
  id: 'p-1' as never,
  name: 'Project',
  repositoryIdentity: 'repo:one',
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T10:00:00Z',
}
const checkout = { id: 'co-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: '2026-10-29T10:00:00Z' }
const task = {
  id: 't-1' as never,
  projectId: project.id,
  title: 'Task',
  description: '',
  createdAt: '2026-10-29T10:00:00Z',
}
const conversation = { id: 'c-1' as never, title: 'Conversation', createdAt: '2026-10-29T10:00:00Z' }
const command: BeginRunCommand = {
  commandId: 'cmd-1',
  issuedAt: '2026-10-29T10:00:01Z',
  runId: 'run-1' as never,
  taskId: task.id,
  conversationId: conversation.id,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-1',
  generation: 1,
  driverId: 'codex',
  connectionId: 'conn-1',
  prompt: 'Fix the bug',
}

const withStore = async (
  use: (store: WorkspaceStore['Service'], run: RunEffect) => Promise<void>,
  filename = ':memory:',
) => {
  const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
  try {
    await use(await runtime.runPromise(WorkspaceStore), effect => runtime.runPromise(effect))
  } finally {
    await runtime.dispose()
  }
}

const setup = async (store: WorkspaceStore['Service'], run: RunEffect) => {
  await run(store.registerProject({ project, mainCheckout: checkout }))
  await run(store.createTask({ task, conversation }))
}

const acceptRun = async (
  store: WorkspaceStore['Service'],
  run: RunEffect,
  runCommand: BeginRunCommand = command,
  ownerEpoch = 7,
  nativeSessionId = 'native-session-1',
) => {
  await run(store.beginRun(runCommand))
  await run(store.claimDispatch(runCommand.runId, ownerEpoch, '2026-10-29T10:00:02Z'))
  await run(
    store.acknowledgeDispatch(runCommand.runId, {
      ownerEpoch,
      nativeSessionId,
      nativeTurnId: 'native-turn-1',
      acknowledgedAt: '2026-10-29T10:00:03Z',
    }),
  )
}

const legacyFingerprint = (value: unknown): string => {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
    if (typeof value === 'object' && value !== null) {
      return `{${Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
        .join(',')}}`
    }
    return JSON.stringify(value)
  }
  return createHash('sha256').update(canonical(value)).digest('hex')
}

describe('WorkspaceStore', () => {
  it('admits only one concurrent direct start per Conversation across checkouts and fresh sessions', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const otherCheckout = {
        id: 'co-parallel' as never,
        projectId: project.id,
        kind: 'worktree' as const,
        path: 'C:/repo/parallel',
        branch: 'watchtower/parallel',
        createdAt: command.issuedAt,
      }
      await run(store.registerCheckout({ commandId: 'register-parallel', checkout: otherCheckout }))
      const second = {
        ...command,
        commandId: 'direct-2',
        runId: 'run-direct-2' as never,
        checkoutId: otherCheckout.id,
        provisionalAgentSessionId: 'session-direct-2',
      }
      const results = await Promise.allSettled([run(store.beginRun(command)), run(store.beginRun(second))])
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(results).toContainEqual({
        status: 'rejected',
        reason: expect.objectContaining({ code: 'admission-conflict' }),
      })
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs).toHaveLength(1)
    })
  })

  it('resumes all paused delegation wakes when promoting the head of a paged queue', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      for (let index = 0; index < 55; index++) {
        await run(
          store.enqueueFollowUp({
            commandId: `wake-${index}`,
            taskId: task.id,
            conversationId: conversation.id,
            issuedAt: command.issuedAt,
            prompt: 'A delegation finished',
            origin: 'delegation',
            delegationId: `dlg-${index}` as never,
          }),
        )
      }
      await run(store.holdQueuedFollowUps(conversation.id, 7))
      const firstPage = await run(store.listQueuedFollowUps(conversation.id, { limit: 50 }))
      expect(firstPage).toMatchObject({ total: 55, truncated: true })
      expect(firstPage.items.every(item => item.held)).toBe(true)
      expect(await run(store.promoteNextFollowUp(conversation.id, command))).toMatchObject({
        followUp: { commandId: 'wake-0' },
      })
      const resumed = await run(store.listQueuedFollowUps(conversation.id, { limit: 50 }))
      const tail = await run(store.listQueuedFollowUps(conversation.id, { afterPosition: resumed.nextAfterPosition! }))
      expect(tail.items).toHaveLength(4)
      expect([...resumed.items, ...tail.items].every(item => !item.held)).toBe(true)
    })
  })

  it('keeps the durable session identity when a resumed run creates another approval', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'finish-first',
          occurredAt: '2026-10-29T10:00:04Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )
      const resumed = {
        ...command,
        commandId: 'resume-request',
        runId: 'run-resumed' as never,
        provisionalAgentSessionId: 'new-provisional-session',
        nativeSessionId: 'native-session-1',
      }
      await run(store.beginRun(resumed))
      const claim = await run(store.claimDispatch(resumed.runId, 7, '2026-10-29T10:00:05Z'))
      expect(claim).toMatchObject({
        agentSessionId: command.provisionalAgentSessionId,
        provisionalAgentSessionId: 'new-provisional-session',
      })
      await run(
        store.bindNativeSession(resumed.runId, {
          ownerEpoch: 7,
          nativeSessionId: 'native-session-1',
          generation: 1,
          recordedAt: '2026-10-29T10:00:06Z',
        }),
      )
      await run(
        store.recordDriverEvent(resumed.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'resumed-approval',
          occurredAt: '2026-10-29T10:00:07Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'request-1',
              runId: resumed.runId,
              sessionId: claim.agentSessionId,
              generation: 1,
              kind: 'approval',
              prompt: 'Continue?',
              options: [],
              questions: [],
            },
          },
        }),
      )
      expect((await run(store.listPendingRuntimeRequests(task.id, 0, 20))).items).toHaveLength(1)
    })
  })

  it('retains attachments and native config choices in receipts, dispatch claims, and promoted follow-ups', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const attachments = [
        { id: 'a'.repeat(64), name: 'notes.txt', mediaType: 'text/plain', size: 10, source: 'reference' as const },
      ]
      const configValues = { thought_level: 'high', mode: 'agent', agent: 'reviewer' }
      const withContext = { ...command, attachments, configValues }
      await run(store.beginRun(withContext))
      expect(await run(store.beginRun(withContext))).toMatchObject({ replayed: true })
      await expect(
        run(store.beginRun({ ...withContext, attachments: [{ ...attachments[0], name: 'other.txt' }] })),
      ).rejects.toMatchObject({ code: 'command-conflict' })
      await expect(
        run(store.beginRun({ ...withContext, configValues: { ...configValues, mode: 'plan' } })),
      ).rejects.toMatchObject({ code: 'command-conflict' })
      expect(await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))).toMatchObject({
        attachments,
        configValues,
      })
      expect((await run(store.readTaskSnapshot(task.id, 10))).runContexts?.[0]).toMatchObject({ configValues })
      const page = await run(store.readConversationPage(conversation.id, 0, 20))
      expect(page.items.find(item => item.userMessage)?.userMessage).toMatchObject({ attachments })
      await run(
        store.failDispatch(command.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:03Z',
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      await run(
        store.enqueueFollowUp({
          commandId: 'queued-context',
          issuedAt: '2026-10-29T10:00:04Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Use the context',
          attachments,
          configValues,
        }),
      )
      expect((await run(store.listQueuedFollowUpHeads())).items[0]?.context).toMatchObject({ configValues })
      const promoted = await run(
        store.promoteNextFollowUp(conversation.id, {
          ...command,
          commandId: 'promote-context',
          runId: 'run-context-promoted' as never,
          provisionalAgentSessionId: 'session-context-promoted',
          configValues: { mode: 'different-promotion-default' },
        }),
      )
      expect(promoted?.followUp).toMatchObject({ attachments, configValues })
      expect(await run(store.claimDispatch('run-context-promoted' as never, 7, '2026-10-29T10:00:05Z'))).toMatchObject({
        attachments,
        configValues,
      })
    })
  })

  it('durably replays registration and task creation while rejecting changed intent', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-registration-receipt-'))
    const filename = join(directory, 'workspace.db')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    try {
      let store = await runtime.runPromise(WorkspaceStore)
      const registered = await runtime.runPromise(
        store.registerProject({ commandId: 'register', project, mainCheckout: checkout }),
      )
      const created = await runtime.runPromise(store.createTask({ commandId: 'create', task, conversation }))
      expect(registered).toMatchObject({ commandId: 'register', replayed: false, reused: false, project })
      expect(created).toEqual({
        commandId: 'create',
        taskId: task.id,
        conversationId: conversation.id,
        replayed: false,
      })
      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)
      expect(
        await runtime.runPromise(
          store.registerProject({
            commandId: 'register',
            project: { ...project, id: 'regenerated' as never, createdAt: '2026-10-30T00:00:00Z' },
            mainCheckout: { ...checkout, id: 'regenerated-checkout' as never },
          }),
        ),
      ).toEqual({ ...registered, replayed: true })
      expect(
        await runtime.runPromise(
          store.createTask({
            commandId: 'create',
            task: { ...task, id: 'regenerated-task' as never, createdAt: '2026-10-30T00:00:00Z' },
            conversation: { ...conversation, id: 'regenerated-conversation' as never },
          }),
        ),
      ).toEqual({ ...created, replayed: true })
      for (const effect of [
        store.registerProject({
          commandId: 'register',
          project: { ...project, name: 'Different' },
          mainCheckout: checkout,
        }),
        store.registerProject({ commandId: 'create', project, mainCheckout: checkout }),
        store.createTask({ commandId: 'create', task: { ...task, title: 'Different' }, conversation }),
      ].map(effect => effect as Effect.Effect<unknown, WorkspaceStoreError>)) {
        expect(await runtime.runPromise(effect.pipe(Effect.flip))).toMatchObject({ code: 'command-conflict' })
      }
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('converts a directory by path when it is registered again after Git initialization', async () => {
    await withStore(async (store, run) => {
      const registration = {
        commandId: 'register-directory',
        project: { ...project, repositoryIdentity: undefined },
        mainCheckout: { ...checkout, kind: 'directory' as const },
      }
      const registered = await run(store.registerProject(registration))
      expect(registered.project.repositoryIdentity).toBeUndefined()
      expect(registered.mainCheckout.kind).toBe('directory')
      expect(await run(store.getProject(project.id))).toMatchObject({ mainCheckout: registered.mainCheckout })
      expect(await run(store.registerProject(registration))).toEqual({ ...registered, replayed: true })
      expect(await run(store.registerProject({ ...registration, commandId: 'reuse-directory' }))).toEqual({
        ...registered,
        commandId: 'reuse-directory',
        reused: true,
      })
      expect(await run(store.registerProject({ ...registration, project, mainCheckout: checkout }))).toEqual({
        ...registered,
        replayed: true,
      })
      const registeredAgain = {
        commandId: 'reuse-after-init',
        project: { ...project, id: 'new-project' as never },
        mainCheckout: { ...checkout, id: 'new-checkout' as never, branch: 'trunk' },
      }
      const converted = await run(store.registerProject(registeredAgain))
      expect(converted).toMatchObject({
        project,
        mainCheckout: { ...checkout, projectId: project.id, branch: 'trunk' },
        reused: true,
      })
      expect(await run(store.getProject(project.id))).toMatchObject({
        project: converted.project,
        mainCheckout: converted.mainCheckout,
      })
      expect(await run(store.registerProject(registeredAgain))).toEqual({ ...converted, replayed: true })
      expect((await run(store.listProjects())).total).toBe(1)
    })
  })

  it('converts a directory checkout in place and binds the receipt to one project', async () => {
    await withStore(async (store, run) => {
      const original = await run(
        store.registerProject({
          project: { ...project, repositoryIdentity: undefined },
          mainCheckout: { ...checkout, kind: 'directory' },
        }),
      )
      await run(store.createTask({ task, conversation }))
      await run(store.beginRun(command))
      const intent = { _tag: 'ConvertDirectoryProject' as const, commandId: 'convert-directory', projectId: project.id }
      const repository = {
        checkoutId: checkout.id,
        path: checkout.path,
        identity: 'git:one',
        branch: 'trunk',
        updatedAt: command.issuedAt,
      }
      const convert = (metadata: typeof repository) => store.registerProject({ ...intent, repository: metadata })

      expect(await run(convert({ ...repository, identity: '' }).pipe(Effect.flip))).toMatchObject({
        code: 'invalid-data',
      })
      expect(await run(convert({ ...repository, path: 'C:/different' }).pipe(Effect.flip))).toMatchObject({
        code: 'membership-conflict',
      })
      const unchanged = await run(store.getProject(project.id))
      expect(unchanged.project).toEqual(original.project)
      expect(unchanged.mainCheckout).toEqual(original.mainCheckout)
      const result = await run(convert(repository))
      expect(result).toMatchObject({
        project: { ...original.project, repositoryIdentity: 'git:one', updatedAt: command.issuedAt },
        mainCheckout: { ...original.mainCheckout, kind: 'main', branch: 'trunk' },
        replayed: false,
      })
      expect(await run(store.getProject(project.id))).toMatchObject({
        project: result.project,
        mainCheckout: result.mainCheckout,
      })
      expect(await run(store.readTaskSnapshot(task.id, 1))).toMatchObject({
        runContexts: [{ checkoutId: original.mainCheckout.id }],
      })
      expect(await run(store.registerProject(intent))).toEqual({ ...result, replayed: true })
      expect(await run(convert({ ...repository, branch: 'later' }))).toEqual({ ...result, replayed: true })
      expect(
        await run(store.registerProject({ ...intent, projectId: 'different' as never }).pipe(Effect.flip)),
      ).toMatchObject({ code: 'command-conflict' })
      expect(
        await run(
          store
            .registerProject({
              ...intent,
              commandId: 'another',
              repository: { ...repository, identity: 'git:different' },
            })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'membership-conflict' })
      expect(
        await run(
          store
            .registerProject({
              ...intent,
              commandId: 'another-checkout',
              repository: { ...repository, checkoutId: 'different' as never },
            })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'membership-conflict' })
    })
  })

  it('coordinates Git initialization with dispatch admission by checkout path', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.reserveGitInitialization(checkout.path, 'initialization'))
      await run(store.releaseGitInitialization(checkout.path, 'different-reservation'))
      expect(await run(store.beginRun(command).pipe(Effect.flip))).toMatchObject({
        code: 'admission-conflict',
        message: 'Wait for Git initialization to finish before starting an agent.',
      })
      expect(await run(store.readOutboxDueAt())).toBeNull()
      await run(store.releaseGitInitialization(checkout.path, 'initialization'))
      // Follow-ups queued while the folder was claimed are owed a pump through the outbox.
      expect(await run(store.readOutboxDueAt())).toBe(0)

      await run(store.beginRun(command))
      const reserve = store.reserveGitInitialization(checkout.path, 'initialization')
      const blocked = {
        code: 'admission-conflict',
        message: 'Wait for the agent to finish before initializing Git.',
      }
      expect(await run(reserve.pipe(Effect.flip))).toMatchObject(blocked)
      await run(store.claimDispatch(command.runId, 7, command.issuedAt))
      expect(await run(reserve.pipe(Effect.flip))).toMatchObject(blocked)
      await run(store.reserveGitInitialization('C:/another-checkout', 'other'))

      await run(
        store.failDispatch(command.runId, {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      await run(reserve)
    })
  })

  it.each(['isScratch', 'isCoach'] as const)('refuses to convert a managed directory marked %s', async marker => {
    await withStore(async (store, run) => {
      const original = await run(
        store.registerProject({
          project: { ...project, [marker]: true, repositoryIdentity: undefined },
          mainCheckout: { ...checkout, kind: 'directory' },
        }),
      )
      expect(
        await run(
          store
            .registerProject({
              _tag: 'ConvertDirectoryProject',
              commandId: 'convert-managed',
              projectId: original.project.id,
              repository: {
                checkoutId: checkout.id,
                path: checkout.path,
                identity: 'git:one',
                updatedAt: command.issuedAt,
              },
            })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'membership-conflict', message: 'This folder is managed by Watchtower.' })
      const unchanged = await run(store.getProject(original.project.id))
      expect(unchanged.project).toEqual(original.project)
      expect(unchanged.mainCheckout).toEqual(original.mainCheckout)
    })
  })

  it.each(['scratch', 'coach'] as const)('refuses user registrations at a managed %s checkout path', async kind => {
    await withStore(async (store, run) => {
      const marker = kind === 'scratch' ? 'isScratch' : 'isCoach'
      await run(
        store.registerProject({
          project: { ...project, id: `workspace-${kind}-project` as never, [marker]: true },
          mainCheckout: checkout,
        }),
      )
      for (const repositoryIdentity of [undefined, 'another-repository', project.repositoryIdentity]) {
        const registration = {
          commandId: 'user-registration',
          project: { ...project, repositoryIdentity },
          mainCheckout: { ...checkout, kind: repositoryIdentity ? ('main' as const) : ('directory' as const) },
        }
        expect(await run(store.registerProject(registration).pipe(Effect.flip))).toMatchObject({
          code: 'membership-conflict',
          message: 'This folder is managed by Watchtower.',
        })
      }
    })
  })

  it.each(['scratch', 'coach'] as const)('refuses to attach managed %s to a user directory project', async kind => {
    await withStore(async (store, run) => {
      const user = await run(
        store.registerProject({
          project: { ...project, repositoryIdentity: undefined },
          mainCheckout: { ...checkout, kind: 'directory' },
        }),
      )
      const marker = kind === 'scratch' ? 'isScratch' : 'isCoach'
      expect(
        await run(
          store
            .registerProject({
              project: { ...project, id: `workspace-${kind}-project` as never, [marker]: true },
              mainCheckout: { ...checkout, id: `workspace-${kind}-checkout` as never },
            })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'membership-conflict' })
      const stored = await run(store.getProject(user.project.id))
      expect(stored.project).toEqual(user.project)
      expect(stored.mainCheckout).toEqual(user.mainCheckout)
    })
  })

  it.each([
    { project: { ...project, repositoryIdentity: undefined }, mainCheckout: checkout },
    { project, mainCheckout: { ...checkout, kind: 'directory' as const } },
  ])('rejects a mismatch between repository identity and checkout kind', async registration => {
    await withStore(async (store, run) => {
      expect(await run(store.registerProject(registration).pipe(Effect.flip))).toMatchObject({ code: 'invalid-data' })
    })
  })

  it('reuses one active repository under concurrent registrations and refuses implicit relocation', async () => {
    await withStore(async (store, run) => {
      const registrations = await Promise.all(
        ['one', 'two'].map(suffix =>
          run(
            store.registerProject({
              commandId: `register-${suffix}`,
              project: { ...project, id: `project-${suffix}` as never },
              mainCheckout: { ...checkout, id: `checkout-${suffix}` as never },
            }),
          ),
        ),
      )
      expect(registrations.map(result => result.reused).sort()).toEqual([false, true])
      expect(registrations[0].project).toEqual(registrations[1].project)
      expect(registrations[0].mainCheckout).toEqual(registrations[1].mainCheckout)
      expect((await run(store.listProjects())).total).toBe(1)
      expect(
        await run(
          store.registerProject({
            commandId: 'register-two',
            project: { ...project, id: 'new-id' as never },
            mainCheckout: { ...checkout, id: 'new-checkout' as never },
          }),
        ),
      ).toEqual({ ...registrations[1], replayed: true })
      expect(
        await run(
          store
            .registerProject({
              commandId: 'moved',
              project: { ...project, id: 'moved-project' as never },
              mainCheckout: { ...checkout, path: 'C:/moved' },
            })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'membership-conflict' })
      expect(await run(store.registerProject({ commandId: 'moved', project, mainCheckout: checkout }))).toMatchObject({
        reused: true,
        replayed: false,
      })
      expect(
        await run(
          store
            .createTask({
              commandId: 'register-one',
              task: { ...task, projectId: registrations[0].project.id },
              conversation,
            })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'command-conflict' })
    })
  })

  it('does not retain a task receipt when its transaction fails', async () => {
    await withStore(async (store, run) => {
      expect(await run(store.createTask({ commandId: 'create', task, conversation }).pipe(Effect.flip))).toMatchObject({
        code: 'not-found',
      })
      await run(store.registerProject({ commandId: 'register', project, mainCheckout: checkout }))
      expect(await run(store.createTask({ commandId: 'create', task, conversation }))).toMatchObject({
        replayed: false,
      })
      expect(
        await run(
          store
            .createTask({ commandId: 'create', task, conversation: { ...conversation, title: 'Changed' } })
            .pipe(Effect.flip),
        ),
      ).toMatchObject({ code: 'command-conflict' })
    })
  })

  it('keeps new receipt keys distinct from legacy IDs and preserves lone surrogates', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-receipt-keys-'))
    const filename = join(directory, 'workspace.db')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const legacyCommand = { ...command, commandId: 'command:"register"' }
      const legacyReceipt = {
        commandId: legacyCommand.commandId,
        runId: command.runId,
        acceptedAt: command.issuedAt,
        replayed: false,
      }
      const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
      try {
        await writer.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${legacyCommand.commandId}, ${legacyFingerprint(legacyCommand)}, ${JSON.stringify(legacyReceipt)})`
          }),
        )
      } finally {
        await writer.dispose()
      }
      const registration = { commandId: 'register', project, mainCheckout: checkout }
      const registered = await runtime.runPromise(store.registerProject(registration))
      expect(await runtime.runPromise(store.registerProject(registration))).toEqual({ ...registered, replayed: true })
      expect(await runtime.runPromise(store.beginRun(legacyCommand))).toEqual({ ...legacyReceipt, replayed: true })
      for (const commandId of ['\ud800', '\ud801', 'command:"register":1']) {
        const request = { ...registration, commandId }
        const receipt = await runtime.runPromise(store.registerProject(request))
        expect(receipt).toMatchObject({ commandId, replayed: false, reused: true })
        expect(await runtime.runPromise(store.registerProject(request))).toEqual({ ...receipt, replayed: true })
      }
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each(['beginRun', 'enqueueFollowUp', 'recordRequestResponse', 'recordSteer'] as const)(
    'preserves whole-command replay and conflict semantics for legacy %s receipts',
    async kind => {
      const directory = mkdtempSync(join(process.cwd(), '.workspace-legacy-receipt-'))
      const filename = join(directory, 'workspace.db')
      const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      const legacyCommand = {
        beginRun: command,
        enqueueFollowUp: {
          commandId: command.commandId,
          issuedAt: command.issuedAt,
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Legacy queue',
        },
        recordRequestResponse: {
          commandId: command.commandId,
          issuedAt: command.issuedAt,
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          requestId: 'legacy-request',
          decision: { kind: 'approve' as const },
        },
        recordSteer: {
          commandId: command.commandId,
          issuedAt: command.issuedAt,
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          message: 'Legacy steering',
        },
      }[kind]
      const receipt = {
        commandId: command.commandId,
        acceptedAt: command.issuedAt,
        replayed: false,
        ...(kind === 'enqueueFollowUp' ? { conversationId: conversation.id } : { runId: command.runId }),
      }
      try {
        const store = await runtime.runPromise(WorkspaceStore)
        const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
        try {
          await writer.runPromise(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient
              yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${command.commandId}, ${legacyFingerprint(legacyCommand)}, ${JSON.stringify(receipt)})`
            }),
          )
        } finally {
          await writer.dispose()
        }
        const invoke = (input: unknown) => {
          switch (kind) {
            case 'beginRun':
              return Effect.runPromise(store.beginRun(input as BeginRunCommand))
            case 'enqueueFollowUp':
              return Effect.runPromise(store.enqueueFollowUp(input as Parameters<typeof store.enqueueFollowUp>[0]))
            case 'recordRequestResponse':
              return Effect.runPromise(
                store.recordRequestResponse(input as Parameters<typeof store.recordRequestResponse>[0]),
              )
            case 'recordSteer':
              return Effect.runPromise(store.recordSteer(input as Parameters<typeof store.recordSteer>[0]))
          }
        }
        expect(await invoke(legacyCommand)).toEqual({ ...receipt, replayed: true })
        await expect(invoke({ ...legacyCommand, issuedAt: '2026-10-30T12:00:00Z' })).rejects.toMatchObject({
          code: 'command-conflict',
        })
        const changedIntent = {
          ...legacyCommand,
          ...{
            beginRun: { prompt: 'Changed' },
            enqueueFollowUp: { prompt: 'Changed' },
            recordRequestResponse: { requestId: 'different-request' },
            recordSteer: { message: 'Changed' },
          }[kind],
        }
        await expect(invoke(changedIntent)).rejects.toMatchObject({ code: 'command-conflict' })
      } finally {
        await runtime.dispose()
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it('allocates unique owner epochs atomically and advances them after reopening the database', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-epoch-'))
    const filename = join(directory, 'workspace.sqlite')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    try {
      let store = await runtime.runPromise(WorkspaceStore)
      const allocated = await Promise.all([
        runtime.runPromise(store.acquireOwnerEpoch('2026-10-29T10:00:00Z')),
        runtime.runPromise(store.acquireOwnerEpoch('2026-10-29T10:00:00Z')),
      ])
      expect(allocated.map(value => value.ownerEpoch).sort()).toEqual([1, 2])
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await acceptRun(store, run, command, 2)
      await expect(runtime.runPromise(store.acquireOwnerEpoch('2026-10-29T10:00:01Z'))).resolves.toMatchObject({
        ownerEpoch: 3,
        recoveredCount: 1,
      })

      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)
      await expect(runtime.runPromise(store.acquireOwnerEpoch('2026-10-29T10:00:02Z'))).resolves.toMatchObject({
        ownerEpoch: 4,
        recoveredCount: 0,
      })
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('recovers every older owned intent and delivery and fails never-claimed work so its Conversation admits again', async () => {
    await withStore(async (store, run) => {
      const projects = [
        project,
        ...[2, 3].map(id => ({
          ...project,
          id: `p-${id}` as never,
          repositoryIdentity: `repo:${id}`,
        })),
      ]
      const checkouts = [
        checkout,
        ...[2, 3].map(id => ({
          ...checkout,
          id: `co-${id}` as never,
          path: `C:/repo-${id}`,
        })),
      ]
      const tasks = [
        task,
        ...[2, 3].map(id => ({
          ...task,
          id: `t-${id}` as never,
          projectId: `p-${id}` as never,
        })),
      ]
      const conversations = [
        conversation,
        ...[2, 3].map(id => ({
          ...conversation,
          id: `c-${id}` as never,
        })),
      ]

      for (let index = 0; index < projects.length; index += 1) {
        const currentProject = projects[index]
        const currentCheckout = checkouts[index]
        const currentTask = tasks[index]
        const currentConversation = conversations[index]
        if (!currentProject || !currentCheckout || !currentTask || !currentConversation)
          throw new Error('workspace fixture is incomplete')
        await run(store.registerProject({ project: currentProject, mainCheckout: currentCheckout }))
        await run(store.createTask({ task: currentTask, conversation: currentConversation }))
      }

      const ownedRuns = [
        { epoch: 4, runId: 'old-run-4', responseId: 'old-request-4' },
        { epoch: 7, runId: 'old-run-7', responseId: 'old-request-7' },
      ]
      for (const [index, owned] of ownedRuns.entries()) {
        const currentTask = tasks[index]
        const currentConversation = conversations[index]
        const currentCheckout = checkouts[index]
        if (!currentTask || !currentConversation || !currentCheckout) throw new Error('workspace fixture is incomplete')
        const runCommand = {
          ...command,
          commandId: `command-${owned.runId}`,
          runId: owned.runId as never,
          taskId: currentTask.id,
          conversationId: currentConversation.id,
          checkoutId: currentCheckout.id,
          provisionalAgentSessionId: `session-${owned.runId}`,
        }
        await acceptRun(store, run, runCommand, owned.epoch, `native-${owned.runId}`)
        await run(
          store.recordDriverEvent(runCommand.runId, {
            ownerEpoch: owned.epoch,
            generation: 1,
            eventId: `request-${owned.runId}`,
            occurredAt: command.issuedAt,
            event: {
              kind: 'requestPending',
              request: {
                requestId: owned.responseId,
                runId: runCommand.runId,
                generation: 1,
                kind: 'approval',
                prompt: 'Approve?',
                questions: [],
              },
            },
          }),
        )
        await run(
          store.recordRequestResponse({
            commandId: `response-${owned.runId}`,
            issuedAt: command.issuedAt,
            runId: runCommand.runId,
            ownerEpoch: owned.epoch,
            generation: 1,
            requestId: owned.responseId,
            decision: { kind: 'approve' },
          }),
        )
      }

      const pendingTask = tasks[2]
      const pendingConversation = conversations[2]
      const pendingCheckout = checkouts[2]
      if (!pendingTask || !pendingConversation || !pendingCheckout) throw new Error('workspace fixture is incomplete')
      await run(
        store.beginRun({
          ...command,
          commandId: 'never-claimed-command',
          runId: 'never-claimed-run' as never,
          taskId: pendingTask.id,
          conversationId: pendingConversation.id,
          checkoutId: pendingCheckout.id,
        }),
      )

      await expect(run(store.acquireOwnerEpoch('2026-10-29T10:00:04Z'))).resolves.toMatchObject({
        ownerEpoch: 8,
        recoveredCount: 2,
      })
      for (const [index, owned] of ownedRuns.entries()) {
        const currentTask = tasks[index]
        if (!currentTask) throw new Error('workspace fixture is incomplete')
        await expect(run(store.readTaskSnapshot(currentTask.id, 10))).resolves.toMatchObject({
          runs: [{ id: owned.runId, status: 'recoveryRequired' }],
          requestResponses: [{ requestId: owned.responseId, state: 'uncertain' }],
        })
      }
      // The Run begun before the restart lost its owner before the claim; it fails instead of fencing its Conversation.
      await expect(run(store.readTaskSnapshot(pendingTask.id, 10))).resolves.toMatchObject({
        runs: [{ id: 'never-claimed-run', status: 'failed', failure: 'launch-failed' }],
      })
      await expect(run(store.claimDispatch('never-claimed-run' as never, 8, command.issuedAt))).rejects.toMatchObject({
        code: 'admission-conflict',
        message: 'Dispatch intent is not pending',
      })
      const next = {
        ...command,
        commandId: 'after-restart-command',
        runId: 'after-restart-run' as never,
        taskId: pendingTask.id,
        conversationId: pendingConversation.id,
        checkoutId: pendingCheckout.id,
        provisionalAgentSessionId: 'after-restart-session',
      }
      await expect(run(store.beginRun(next))).resolves.toMatchObject({ runId: 'after-restart-run', replayed: false })
      await expect(run(store.claimDispatch(next.runId, 8, command.issuedAt))).resolves.toMatchObject({ ownerEpoch: 8 })
    })
  })

  it('binds the native session before submit without accepting the turn, then preserves early request state on acknowledgement', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      const acquisition = await run(store.acquireOwnerEpoch(command.issuedAt))
      const ownerEpoch = acquisition.ownerEpoch
      await run(store.claimDispatch(command.runId, ownerEpoch, command.issuedAt))
      const binding = {
        ownerEpoch,
        nativeSessionId: 'native-session-pre-submit',
        generation: 1,
        recordedAt: command.issuedAt,
      }
      await run(store.bindNativeSession(command.runId, { ...binding, configValues: { agent: 'reviewer' } }))
      await expect(run(store.readTaskSnapshot(task.id, 10))).resolves.toMatchObject({
        runs: [{ id: command.runId, status: 'starting', nativeTurnId: null, sessionId: 'session-1' }],
        runContexts: [{ runId: command.runId, configValues: { agent: 'reviewer' } }],
      })
      await expect(run(store.pageEvents(0, 10))).resolves.toMatchObject({
        events: [{ kind: 'runQueued' }, { kind: 'dispatchClaimed' }],
      })
      await expect(
        run(store.bindNativeSession(command.runId, { ...binding, nativeSessionId: 'different-session' })),
      ).rejects.toMatchObject({
        code: 'membership-conflict',
      })
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch,
          generation: 1,
          eventId: 'early-request',
          occurredAt: '2026-10-29T10:00:03Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'early-approval',
              runId: command.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'approval',
              prompt: 'Approve the action?',
              questions: [],
            },
          },
        }),
      )
      await run(
        store.recordRequestResponse({
          commandId: 'early-response',
          issuedAt: '2026-10-29T10:00:04Z',
          runId: command.runId,
          ownerEpoch,
          generation: 1,
          requestId: 'early-approval',
          decision: { kind: 'approve' },
        }),
      )
      await expect(run(store.readTaskSnapshot(task.id, 10))).resolves.toMatchObject({
        runs: [{ status: 'awaitingInput', startedAt: '2026-10-29T10:00:03Z', nativeTurnId: null }],
        requestResponses: [{ requestId: 'early-approval', state: 'pending' }],
      })
      await run(
        store.acknowledgeDispatch(command.runId, {
          ownerEpoch,
          nativeSessionId: binding.nativeSessionId,
          nativeTurnId: 'submit-confirmed-turn',
          acknowledgedAt: '2026-10-29T10:00:05Z',
        }),
      )
      await expect(run(store.readTaskSnapshot(task.id, 10))).resolves.toMatchObject({
        runs: [{ status: 'awaitingInput', startedAt: '2026-10-29T10:00:03Z', nativeTurnId: 'submit-confirmed-turn' }],
      })
      const events = await run(store.pageEvents(0, 20))
      expect(events.events.map(event => event.kind)).toContain('runStarted')
      await expect(
        run(
          store.acknowledgeDispatch(command.runId, {
            ownerEpoch,
            nativeSessionId: binding.nativeSessionId,
            nativeTurnId: 'submit-confirmed-turn',
            acknowledgedAt: '2026-10-29T10:00:05Z',
          }),
        ),
      ).resolves.toBeUndefined()
    })
  })

  it('recovers pending deliveries on an already terminal run', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'terminal-pending',
          occurredAt: command.issuedAt,
          event: {
            kind: 'requestPending',
            request: {
              runId: command.runId,
              requestId: 'terminal-request',
              generation: 1,
              kind: 'approval',
              prompt: 'Allow?',
              questions: [],
            },
          },
        }),
      )
      await run(
        store.recordRequestResponse({
          commandId: 'terminal-response',
          issuedAt: command.issuedAt,
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          requestId: 'terminal-request',
          decision: { kind: 'approve' },
        }),
      )
      await run(
        store.recordSteer({
          commandId: 'terminal-steer',
          issuedAt: command.issuedAt,
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          message: 'Focus',
        }),
      )
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'terminal-completed',
          occurredAt: command.issuedAt,
          event: { kind: 'turnCompleted' },
        }),
      )
      expect(await run(store.recoverWorker(7, command.issuedAt))).toBe(0)
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.runs).toMatchObject([{ status: 'completed' }])
      expect(snapshot.requestResponses).toMatchObject([{ state: 'uncertain', recoveryReason: 'worker-replaced' }])
      expect(snapshot.steerIntents).toMatchObject([{ state: 'uncertain', recoveryReason: 'worker-replaced' }])
      expect(snapshot.requestResponseSummary).toMatchObject({ pendingCount: 0, uncertainCount: 1 })
      expect(snapshot.steerIntentSummary).toMatchObject({ pendingCount: 0, uncertainCount: 1 })
    })
  })

  it('prioritizes unresolved deliveries in bounded snapshots while cursor pages retain complete history', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      for (let index = 0; index < 6; index += 1) {
        await run(
          store.recordDriverEvent(command.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: `priority-pending-${index}`,
            occurredAt: command.issuedAt,
            event: {
              kind: 'requestPending',
              request: {
                runId: command.runId,
                requestId: `priority-request-${index}`,
                generation: 1,
                kind: 'approval',
                prompt: 'Allow?',
                questions: [],
              },
            },
          }),
        )
        await run(
          store.recordRequestResponse({
            commandId: `priority-response-${index}`,
            issuedAt: command.issuedAt,
            runId: command.runId,
            ownerEpoch: 7,
            generation: 1,
            requestId: `priority-request-${index}`,
            decision: { kind: 'approve' },
          }),
        )
        await run(
          store.recordSteer({
            commandId: `priority-steer-${index}`,
            issuedAt: command.issuedAt,
            runId: command.runId,
            ownerEpoch: 7,
            generation: 1,
            message: 'Focus',
          }),
        )
        if (index > 0) {
          const outcome = {
            ownerEpoch: 7,
            occurredAt: command.issuedAt,
            outcome: index === 1 ? ('uncertain' as const) : ('accepted' as const),
          }
          await run(store.settleRequestResponse(command.runId, `priority-request-${index}`, outcome))
          await run(store.settleSteer(command.runId, `priority-steer-${index}`, outcome))
        }
      }
      const snapshot = await run(store.readTaskSnapshot(task.id, 2))
      expect(snapshot.requestResponses).toMatchObject([
        { commandId: 'priority-response-0', state: 'pending' },
        { commandId: 'priority-response-1', state: 'uncertain' },
      ])
      expect(snapshot.steerIntents).toMatchObject([
        { commandId: 'priority-steer-0', state: 'pending' },
        { commandId: 'priority-steer-1', state: 'uncertain' },
      ])
      expect(snapshot.requestResponseSummary).toMatchObject({
        total: 6,
        truncated: true,
        pendingCount: 1,
        uncertainCount: 1,
      })
      const first = await run(store.listRequestResponses(task.id, { limit: 2 }))
      expect(first.items.map(item => item.commandId)).toEqual(['priority-response-0', 'priority-response-1'])
      expect(first).toMatchObject({ total: 6, truncated: true })
      if (first.nextAfterPosition === null) throw new Error('Expected a response history cursor')
      const second = await run(
        store.listRequestResponses(task.id, { afterPosition: first.nextAfterPosition, limit: 50 }),
      )
      expect(second.items.map(item => item.commandId)).toEqual([
        'priority-response-2',
        'priority-response-3',
        'priority-response-4',
        'priority-response-5',
      ])
      expect(second).toMatchObject({ total: 6, truncated: false, nextAfterPosition: null })
      for (const options of [{ afterPosition: -1 }, { afterPosition: 0.5 }, { limit: 0 }, { limit: 51 }]) {
        await expect(run(store.listQueuedFollowUps(conversation.id, options))).rejects.toMatchObject({
          code: 'invalid-data',
        })
        await expect(run(store.listRequestResponses(task.id, options))).rejects.toMatchObject({ code: 'invalid-data' })
        await expect(run(store.listSteerIntents(task.id, options))).rejects.toMatchObject({ code: 'invalid-data' })
      }
    })
  })

  it.each(['memory', 'file'] as const)(
    'recovers pending deliveries as uncertain without resending (%s)',
    async storage => {
      const directory = storage === 'file' ? mkdtempSync(join(process.cwd(), '.workspace-recovery-')) : undefined
      const filename = directory ? join(directory, 'workspace.db') : ':memory:'
      let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      try {
        let store = await runtime.runPromise(WorkspaceStore)
        let run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        await acceptRun(store, run)
        await run(
          store.recordDriverEvent(command.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: 'pending-recovery',
            occurredAt: command.issuedAt,
            event: {
              kind: 'requestPending',
              request: {
                runId: command.runId,
                requestId: 'recovery-request',
                generation: 1,
                kind: 'approval',
                prompt: 'Allow?',
                questions: [],
              },
            },
          }),
        )
        await run(
          store.recordRequestResponse({
            commandId: 'recovery-response',
            issuedAt: command.issuedAt,
            runId: command.runId,
            ownerEpoch: 7,
            generation: 1,
            requestId: 'recovery-request',
            decision: { kind: 'approve' },
          }),
        )
        await run(
          store.recordSteer({
            commandId: 'recovery-steer',
            issuedAt: command.issuedAt,
            runId: command.runId,
            ownerEpoch: 7,
            generation: 1,
            message: 'Focus',
          }),
        )
        if (directory) {
          await runtime.dispose()
          runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
          store = await runtime.runPromise(WorkspaceStore)
          run = effect => runtime.runPromise(effect)
        }
        await run(store.recoverWorker(7, command.issuedAt))
        const snapshot = await run(store.readTaskSnapshot(task.id, 10))
        expect(snapshot.requestResponses).toMatchObject([
          { state: 'uncertain', delivery: { outcome: 'uncertain' }, recoveryReason: 'worker-replaced' },
        ])
        expect(snapshot.steerIntents).toMatchObject([
          { state: 'uncertain', delivery: { outcome: 'uncertain' }, recoveryReason: 'worker-replaced' },
        ])
        expect(
          [...(snapshot.requestResponses ?? []), ...(snapshot.steerIntents ?? [])].some(
            intent => intent.state === 'pending',
          ),
        ).toBe(false)
        const page = await run(store.pageEvents(0, 100))
        expect(
          page.events.filter(event => event.kind === 'requestResponseSettled' || event.kind === 'steerSettled'),
        ).toMatchObject([
          { data: { outcome: 'uncertain', reason: 'worker-replaced' } },
          { data: { outcome: 'uncertain', reason: 'worker-replaced' } },
        ])
        await run(store.recoverWorker(7, command.issuedAt))
        expect((await run(store.pageEvents(0, 100))).highWatermark).toBe(page.highWatermark)
        if (directory) {
          await runtime.dispose()
          runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
          store = await runtime.runPromise(WorkspaceStore)
          run = effect => runtime.runPromise(effect)
          expect((await run(store.readTaskSnapshot(task.id, 10))).requestResponses).toMatchObject([
            { state: 'uncertain' },
          ])
        }
      } finally {
        await runtime.dispose()
        if (directory) rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it('fences response and steering intent delivery and reconciles a late native resolution', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'approval-pending',
          occurredAt: command.issuedAt,
          event: {
            kind: 'requestPending',
            request: {
              runId: command.runId,
              requestId: 'approval',
              generation: 1,
              kind: 'approval',
              prompt: 'Allow?',
              questions: [],
            },
          },
        }),
      )
      const response = {
        commandId: 'respond-epoch',
        issuedAt: command.issuedAt,
        runId: command.runId,
        ownerEpoch: 7,
        generation: 1,
        requestId: 'approval',
        decision: { kind: 'approve' as const },
      }
      const steer = {
        commandId: 'steer-epoch',
        issuedAt: command.issuedAt,
        runId: command.runId,
        ownerEpoch: 7,
        generation: 1,
        message: 'Focus',
      }
      await expect(run(store.recordRequestResponse({ ...response, ownerEpoch: 6 }))).rejects.toMatchObject({
        code: 'stale-epoch',
      })
      await expect(run(store.recordSteer({ ...steer, ownerEpoch: 6 }))).rejects.toMatchObject({ code: 'stale-epoch' })
      await expect(run(store.recordSteer({ ...steer, generation: 2 }))).rejects.toMatchObject({
        code: 'membership-conflict',
      })
      await expect(run(store.recordSteer({ ...steer, expectedNativeTurnId: 'wrong-turn' }))).rejects.toMatchObject({
        code: 'membership-conflict',
      })
      await run(store.recordRequestResponse(response))
      await run(store.recordSteer(steer))
      const accepted = {
        ownerEpoch: 7,
        occurredAt: command.issuedAt,
        outcome: 'accepted' as const,
        nativeConfirmation: 'confirmed' as const,
      }
      await expect(
        run(store.settleRequestResponse(command.runId, 'approval', { ...accepted, ownerEpoch: 6 })),
      ).rejects.toMatchObject({ code: 'stale-epoch' })
      await expect(
        run(store.settleSteer(command.runId, steer.commandId, { ...accepted, ownerEpoch: 6 })),
      ).rejects.toMatchObject({ code: 'stale-epoch' })
      await run(store.settleRequestResponse(command.runId, 'approval', accepted))
      await run(store.settleRequestResponse(command.runId, 'approval', accepted))
      await run(store.settleSteer(command.runId, steer.commandId, { ...accepted, outcome: 'failed' }))
      const high = (await run(store.pageEvents(0, 100))).highWatermark
      await run(store.settleSteer(command.runId, steer.commandId, { ...accepted, outcome: 'failed' }))
      expect((await run(store.pageEvents(0, 100))).highWatermark).toBe(high)
      await expect(
        run(store.settleRequestResponse(command.runId, 'approval', { ...accepted, outcome: 'uncertain' })),
      ).rejects.toMatchObject({ code: 'invalid-transition' })
      await expect(run(store.settleSteer(command.runId, steer.commandId, accepted))).rejects.toMatchObject({
        code: 'invalid-transition',
      })
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'approval-resolved',
          occurredAt: command.issuedAt,
          event: { kind: 'requestResolved', requestId: 'approval', decision: { kind: 'approve' } },
        }),
      )
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.requestResponses).toMatchObject([
        { state: 'resolved', delivery: { outcome: 'accepted', nativeConfirmation: 'confirmed' } },
      ])
      expect(snapshot.steerIntents).toMatchObject([{ state: 'failed' }])
      expect(
        await run(store.recordRequestResponse({ ...response, ownerEpoch: 8, issuedAt: '2026-10-30T12:00:00Z' })),
      ).toEqual({
        commandId: response.commandId,
        runId: command.runId,
        acceptedAt: response.issuedAt,
        replayed: true,
      })
      for (const changed of [{ requestId: 'another-request' }, { runId: 'another-run' as never }, { generation: 2 }]) {
        await expect(run(store.recordRequestResponse({ ...response, ...changed }))).rejects.toMatchObject({
          code: 'command-conflict',
        })
      }
    })
  })

  it.each(['unknown', 'generation', 'resolved', 'expired'] as const)(
    'rejects a stale %s approval without recording an intent',
    async reason => {
      await withStore(async (store, run) => {
        await setup(store, run)
        await acceptRun(store, run)
        if (reason !== 'unknown') {
          await run(
            store.recordDriverEvent(command.runId, {
              ownerEpoch: 7,
              generation: 1,
              eventId: 'pending',
              occurredAt: command.issuedAt,
              event: {
                kind: 'requestPending',
                request: {
                  runId: command.runId,
                  requestId: 'approval',
                  generation: 1,
                  kind: 'approval',
                  prompt: 'Allow?',
                  questions: [],
                },
              },
            }),
          )
        }
        if (reason === 'resolved') {
          await run(
            store.recordDriverEvent(command.runId, {
              ownerEpoch: 7,
              generation: 1,
              eventId: 'resolved',
              occurredAt: command.issuedAt,
              event: { kind: 'requestResolved', requestId: 'approval', decision: { kind: 'approve' } },
            }),
          )
        }
        if (reason === 'expired') {
          await run(
            store.recordDriverEvent(command.runId, {
              ownerEpoch: 7,
              generation: 1,
              eventId: 'complete',
              occurredAt: command.issuedAt,
              event: { kind: 'turnCompleted' },
            }),
          )
        }
        await expect(
          run(
            store.recordRequestResponse({
              commandId: 'respond-stale',
              issuedAt: command.issuedAt,
              runId: command.runId,
              ownerEpoch: 7,
              generation: reason === 'generation' ? 2 : 1,
              requestId: 'approval',
              decision: { kind: 'approve' },
            }),
          ),
        ).rejects.toMatchObject({ code: 'stale-request' })
        expect((await run(store.readTaskSnapshot(task.id, 10))).requestResponses).toEqual([])
      })
    },
  )

  it('rejects steering on a run that failed before a native session existed', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      await run(
        store.failDispatch(command.runId, {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      await expect(
        run(
          store.recordSteer({
            commandId: 'steer-failed',
            issuedAt: command.issuedAt,
            runId: command.runId,
            ownerEpoch: 7,
            generation: 1,
            message: 'Continue',
          }),
        ),
      ).rejects.toMatchObject({ code: 'invalid-transition' })
    })
  })

  it('preserves ordered queued follow-ups across file-backed reopen and rolls back failed promotion', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-queue-'))
    const filename = join(directory, 'workspace.db')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    try {
      let store = await runtime.runPromise(WorkspaceStore)
      let run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const followUp = {
        commandId: 'queue-reopen-1',
        taskId: task.id,
        conversationId: conversation.id,
        prompt: 'First',
        issuedAt: command.issuedAt,
        modelId: 'explicit-model',
        modeId: null,
      }
      await run(store.enqueueFollowUp(followUp))
      await run(store.enqueueFollowUp({ ...followUp, commandId: 'queue-reopen-2', prompt: 'Second' }))
      await expect(run(store.enqueueFollowUp({ ...followUp, prompt: 'Conflicting' }))).rejects.toMatchObject({
        code: 'command-conflict',
      })
      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)
      run = effect => runtime.runPromise(effect)
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toMatchObject([
        { prompt: 'First' },
        { prompt: 'Second' },
      ])
      expect((await run(store.readTaskSnapshot(task.id, 10))).queuedFollowUps).toHaveLength(2)
      await expect(
        run(store.promoteNextFollowUp(conversation.id, { ...command, checkoutId: 'missing' as never })),
      ).rejects.toMatchObject({ code: 'not-found' })
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toHaveLength(2)
      const promoted = await run(
        store.promoteNextFollowUp(conversation.id, { ...command, nativeSessionId: 'native-existing' }),
      )
      expect(promoted?.followUp.commandId).toBe(followUp.commandId)
      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)
      run = effect => runtime.runPromise(effect)
      expect(
        await run(
          store.promoteNextFollowUp(conversation.id, {
            ...command,
            nativeSessionId: 'native-existing',
            runId: 'reopened-new-run' as never,
            issuedAt: '2026-10-30T12:00:00Z',
            provisionalAgentSessionId: 'reopened-session',
          }),
        ),
      ).toEqual({ ...promoted, receipt: { ...promoted?.receipt, replayed: true } })
      expect(
        await run(store.promoteNextFollowUp(conversation.id, { ...command, commandId: 'cannot-promote-twice' })),
      ).toBeNull()
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toMatchObject([{ prompt: 'Second' }])
      const claim = await run(store.claimDispatch(command.runId, 7, command.issuedAt))
      expect(claim).toMatchObject({
        prompt: 'First',
        modelId: 'explicit-model',
        modeId: null,
        nativeSessionId: 'native-existing',
      })
      await run(store.cancelQueuedFollowUp(conversation.id, 'queue-reopen-2'))
      expect(
        await run(store.enqueueFollowUp({ ...followUp, commandId: 'queue-reopen-2', prompt: 'Second' })),
      ).toMatchObject({ replayed: true })
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toEqual([])
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('replays promotion before checking active Runs or the queue without promoting another follow-up', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const followUp = {
        commandId: 'promotion-queue-1',
        taskId: task.id,
        conversationId: conversation.id,
        prompt: 'Queued intent',
        issuedAt: command.issuedAt,
      }
      await run(store.enqueueFollowUp(followUp))
      await run(store.enqueueFollowUp({ ...followUp, commandId: 'promotion-queue-2', prompt: 'Next intent' }))
      const promoted = await run(store.promoteNextFollowUp(conversation.id, command))
      expect(promoted).toMatchObject({
        followUp: { ...followUp, position: 1 },
        receipt: { runId: command.runId, acceptedAt: command.issuedAt, replayed: false },
      })
      const retry = {
        ...command,
        runId: 'regenerated-run' as never,
        provisionalAgentSessionId: 'regenerated-session',
        issuedAt: '2026-10-30T12:00:00Z',
      }
      expect(await run(store.promoteNextFollowUp(conversation.id, retry))).toEqual({
        ...promoted,
        receipt: { ...promoted?.receipt, replayed: true },
      })
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toMatchObject([
        { commandId: 'promotion-queue-2' },
      ])
      await expect(run(store.beginRun(command))).rejects.toMatchObject({ code: 'command-conflict' })

      for (const changed of [
        { prompt: 'Changed intent' },
        { taskId: 'other-task' as never },
        { checkoutId: 'other-checkout' as never },
      ]) {
        await expect(run(store.promoteNextFollowUp(conversation.id, { ...retry, ...changed }))).rejects.toMatchObject({
          code: 'command-conflict',
        })
      }
      await run(store.cancelQueuedFollowUp(conversation.id, 'promotion-queue-2'))
      const claim = await run(store.claimDispatch(command.runId, 7, command.issuedAt))
      expect(claim.prompt).toBe('Queued intent')
      await run(
        store.failDispatch(command.runId, {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      expect(await run(store.promoteNextFollowUp(conversation.id, retry))).toEqual({
        ...promoted,
        receipt: { ...promoted?.receipt, replayed: true },
      })
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toEqual([])
      expect((await run(store.readTaskSnapshot(task.id, 20))).runs).toHaveLength(1)
    })
  })

  it('persists the requested access mode on dispatch and applies the fail-safe default when absent', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const full = {
        ...command,
        commandId: 'access-full',
        runId: 'run-access-full' as never,
        provisionalAgentSessionId: 'session-access-full',
        accessMode: 'full-access' as const,
      }
      await run(store.beginRun(full))
      expect(await run(store.claimDispatch(full.runId, 7, '2026-10-29T10:00:02Z'))).toMatchObject({
        accessMode: 'full-access',
      })
      await run(
        store.failDispatch(full.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:03Z',
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )

      const defaulted = {
        ...command,
        commandId: 'access-default',
        runId: 'run-access-default' as never,
        provisionalAgentSessionId: 'session-access-default',
      }
      await run(store.beginRun(defaulted))
      expect(await run(store.claimDispatch(defaulted.runId, 7, '2026-10-29T10:00:04Z'))).toMatchObject({
        accessMode: 'approval-required',
      })
    })
  })

  it('replays an absent access mode as the default and rejects a changed mode on the same command', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const base = {
        ...command,
        commandId: 'access-replay',
        runId: 'run-access-replay' as never,
        provisionalAgentSessionId: 'session-access-replay',
      }
      const receipt = await run(store.beginRun(base))
      expect(await run(store.beginRun({ ...base, accessMode: 'approval-required' }))).toEqual({
        ...receipt,
        replayed: true,
      })
      await expect(run(store.beginRun({ ...base, accessMode: 'full-access' }))).rejects.toMatchObject({
        code: 'command-conflict',
      })
    })
  })

  it('keeps the persisted fingerprint of a command without an access mode unchanged', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-access-fingerprint-'))
    const filename = join(directory, 'workspace.db')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const reader = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      await runtime.runPromise(store.registerProject({ project, mainCheckout: checkout }))
      await runtime.runPromise(store.createTask({ task, conversation }))
      const withoutMode = { ...command, commandId: 'access-legacy' }
      await runtime.runPromise(store.beginRun(withoutMode))
      const stored = await reader.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const rows =
            yield* sql`SELECT fingerprint FROM workspace_command_receipt WHERE command_id = ${'command:"access-legacy"'}`
          return String(rows[0]?.fingerprint)
        }),
      )
      // Server-assigned fields are excluded from the intent; an absent mode must not add a key to it.
      const serverFields = ['issuedAt', 'occurredAt', 'ownerEpoch', 'runId', 'provisionalAgentSessionId']
      const intent = Object.fromEntries(Object.entries(withoutMode).filter(([field]) => !serverFields.includes(field)))
      expect(stored).toBe(`v2:${legacyFingerprint({ kind: 'beginRun', intent })}`)
    } finally {
      await reader.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('promotes a queued follow-up with its own access mode before the promotion command default', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const followUp = {
        commandId: 'access-queue-1',
        taskId: task.id,
        conversationId: conversation.id,
        prompt: 'Queued with edits',
        issuedAt: command.issuedAt,
        accessMode: 'auto-accept-edits' as const,
      }
      await run(store.enqueueFollowUp(followUp))
      await run(
        store.enqueueFollowUp({
          ...followUp,
          commandId: 'access-queue-2',
          prompt: 'Queued with the command default',
          accessMode: undefined,
        }),
      )
      const first = {
        ...command,
        commandId: 'access-promote-1',
        runId: 'run-access-promote-1' as never,
        provisionalAgentSessionId: 'session-access-promote-1',
        accessMode: 'full-access' as const,
      }
      expect(await run(store.promoteNextFollowUp(conversation.id, first))).toMatchObject({
        followUp: { accessMode: 'auto-accept-edits' },
      })
      expect(await run(store.claimDispatch(first.runId, 7, command.issuedAt))).toMatchObject({
        accessMode: 'auto-accept-edits',
      })
      await run(
        store.failDispatch(first.runId, {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )

      const second = {
        ...first,
        commandId: 'access-promote-2',
        runId: 'run-access-promote-2' as never,
        provisionalAgentSessionId: 'session-access-promote-2',
      }
      expect(await run(store.promoteNextFollowUp(conversation.id, second))).toMatchObject({
        followUp: { prompt: 'Queued with the command default' },
      })
      expect(await run(store.claimDispatch(second.runId, 7, command.issuedAt))).toMatchObject({
        accessMode: 'full-access',
      })
    })
  })

  it('defaults a dispatch recorded before the access mode migration to approval-required', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-access-upgrade-'))
    const filename = join(directory, 'workspace.db')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      await runtime.runPromise(store.registerProject({ project, mainCheckout: checkout }))
      await runtime.runPromise(store.createTask({ task, conversation }))
      const pending = {
        ...command,
        commandId: 'access-upgrade',
        runId: 'run-access-upgrade' as never,
        provisionalAgentSessionId: 'session-access-upgrade',
        accessMode: 'full-access' as const,
      }
      await runtime.runPromise(store.beginRun(pending))
      await runtime.dispose()

      const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
      try {
        await writer.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`ALTER TABLE workspace_dispatch_intent DROP COLUMN access_mode`
            yield* sql`ALTER TABLE workspace_dispatch_intent DROP COLUMN config_values`
            yield* sql`ALTER TABLE workspace_follow_up_queue DROP COLUMN held`
            yield* sql`DROP TABLE IF EXISTS workspace_delegation`
            yield* sql`ALTER TABLE workspace_message DROP COLUMN delegation_id`
            yield* sql`ALTER TABLE workspace_message DROP COLUMN origin`
            yield* sql`DROP INDEX index_side_chat_bring_back_pending`
            yield* sql`DROP TABLE workspace_side_chat_bring_back`
            yield* sql`DROP INDEX index_tasks_by_project_listed`
            yield* sql`ALTER TABLE workspace_task DROP COLUMN side_chat`
            yield* sql`DELETE FROM watchtower_sql_migrations WHERE migration_id >= 10`
          }),
        )
      } finally {
        await writer.dispose()
      }

      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      const upgraded = await runtime.runPromise(WorkspaceStore)
      expect(await runtime.runPromise(upgraded.claimDispatch(pending.runId, 7, command.issuedAt))).toMatchObject({
        accessMode: 'approval-required',
      })
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('repairs the side chat schema when another migration already holds version 15', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-side-chat-repair-'))
    const filename = join(directory, 'workspace.db')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      await runtime.runPromise(store.registerProject({ project, mainCheckout: checkout }))
      await runtime.dispose()

      const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
      try {
        await writer.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`DROP INDEX index_side_chat_bring_back_pending`
            yield* sql`DROP TABLE workspace_side_chat_bring_back`
            yield* sql`DROP INDEX index_tasks_by_project_listed`
            yield* sql`ALTER TABLE workspace_task DROP COLUMN side_chat`
            yield* sql`UPDATE watchtower_sql_migrations SET name = 'index_dispatch_intents_by_conversation' WHERE migration_id = 15`
            yield* sql`DELETE FROM watchtower_sql_migrations WHERE migration_id > 16`
          }),
        )
      } finally {
        await writer.dispose()
      }

      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      const repaired = await runtime.runPromise(WorkspaceStore)
      await runtime.runPromise(repaired.createTask({ task, conversation }))
      const page = await runtime.runPromise(repaired.listTasks(project.id))
      expect(page.items).toMatchObject([{ id: task.id }])
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('refuses to claim a dispatch whose stored access mode fails validation', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-access-invalid-'))
    const filename = join(directory, 'workspace.db')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      await runtime.runPromise(store.registerProject({ project, mainCheckout: checkout }))
      await runtime.runPromise(store.createTask({ task, conversation }))
      await runtime.runPromise(store.beginRun({ ...command, commandId: 'access-invalid' }))
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_dispatch_intent SET access_mode = ${'unsafe-mode'} WHERE run_id = ${command.runId}`
        }),
      )
      await expect(runtime.runPromise(store.claimDispatch(command.runId, 7, command.issuedAt))).rejects.toMatchObject({
        code: 'invalid-data',
      })
    } finally {
      await writer.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('records steering before delivery and rejects a terminal run', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      const steer = {
        commandId: 'steer-1',
        runId: command.runId,
        ownerEpoch: 7,
        generation: 1,
        expectedNativeTurnId: 'native-turn-1',
        message: 'Focus on tests',
        issuedAt: command.issuedAt,
      }
      expect(await run(store.recordSteer(steer))).toMatchObject({ replayed: false })
      expect(await run(store.recordSteer({ ...steer, ownerEpoch: 8, issuedAt: '2026-10-30T12:00:00Z' }))).toEqual({
        commandId: steer.commandId,
        runId: command.runId,
        acceptedAt: steer.issuedAt,
        replayed: true,
      })
      for (const changed of [
        { message: 'Different intent' },
        { runId: 'another-run' as never },
        { expectedNativeTurnId: 'another-turn' },
        { generation: 2 },
      ]) {
        await expect(run(store.recordSteer({ ...steer, ...changed }))).rejects.toMatchObject({
          code: 'command-conflict',
        })
      }
      await run(
        store.settleSteer(command.runId, steer.commandId, {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          outcome: 'accepted',
          nativeConfirmation: 'unconfirmed',
        }),
      )
      expect((await run(store.readTaskSnapshot(task.id, 20))).steerIntents).toMatchObject([
        { state: 'accepted', delivery: { nativeConfirmation: 'unconfirmed' } },
      ])
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'completed',
          occurredAt: command.issuedAt,
          event: { kind: 'turnCompleted' },
        }),
      )
      await expect(run(store.recordSteer({ ...steer, commandId: 'steer-2' }))).rejects.toMatchObject({
        code: 'invalid-transition',
      })
    })
  })

  it('promotes only one queued follow-up atomically and blocks promotion while a run is active', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const followUp = {
        commandId: 'queue-1',
        taskId: task.id,
        conversationId: conversation.id,
        prompt: 'Follow up',
        issuedAt: command.issuedAt,
      }
      expect(await run(store.enqueueFollowUp(followUp))).toMatchObject({ replayed: false })
      expect(await run(store.enqueueFollowUp({ ...followUp, issuedAt: '2026-10-30T12:00:00Z' }))).toEqual({
        commandId: followUp.commandId,
        conversationId: conversation.id,
        acceptedAt: followUp.issuedAt,
        replayed: true,
      })
      await expect(run(store.enqueueFollowUp({ ...followUp, prompt: 'Different intent' }))).rejects.toMatchObject({
        code: 'command-conflict',
      })
      await run(store.enqueueFollowUp({ ...followUp, commandId: 'queue-2', prompt: 'Second' }))
      const promoted = await Promise.all([
        run(store.promoteNextFollowUp(conversation.id, command)),
        run(store.promoteNextFollowUp(conversation.id, { ...command, runId: 'run-2' as never, commandId: 'start-2' })),
      ])
      expect(promoted.filter(Boolean)).toHaveLength(1)
      expect((await run(store.readTaskSnapshot(task.id, 20))).runs).toMatchObject([{ status: 'queued' }])
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toMatchObject([
        { commandId: 'queue-2', prompt: 'Second' },
      ])
      expect(await run(store.promoteNextFollowUp(conversation.id, { ...command, commandId: 'start-3' }))).toBeNull()
      await run(store.cancelQueuedFollowUp(conversation.id, 'queue-2'))
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toEqual([])
    })
  })

  it('records a response before delivery, fences stale approvals and retains uncertainty', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'approval',
          occurredAt: command.issuedAt,
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'approval-1',
              runId: command.runId,
              generation: 1,
              kind: 'approval',
              prompt: 'Approve',
              questions: [],
            },
          },
        }),
      )
      const response = {
        commandId: 'respond-1',
        runId: command.runId,
        ownerEpoch: 7,
        generation: 1,
        requestId: 'approval-1',
        decision: { kind: 'approve' as const },
        issuedAt: command.issuedAt,
      }
      expect(await run(store.recordRequestResponse(response))).toMatchObject({ replayed: false })
      expect((await run(store.readTaskSnapshot(task.id, 20))).requestResponses).toMatchObject([{ state: 'pending' }])
      expect(
        await run(store.recordRequestResponse({ ...response, ownerEpoch: 8, issuedAt: '2026-10-30T12:00:00Z' })),
      ).toEqual({
        commandId: response.commandId,
        runId: command.runId,
        acceptedAt: response.issuedAt,
        replayed: true,
      })
      for (const changed of [{ requestId: 'another-request' }, { runId: 'another-run' as never }, { generation: 2 }]) {
        await expect(run(store.recordRequestResponse({ ...response, ...changed }))).rejects.toMatchObject({
          code: 'command-conflict',
        })
      }
      await expect(run(store.recordRequestResponse({ ...response, decision: { kind: 'deny' } }))).rejects.toMatchObject(
        { code: 'command-conflict' },
      )
      await run(
        store.settleRequestResponse(command.runId, 'approval-1', {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          outcome: 'uncertain',
        }),
      )
      expect((await run(store.readTaskSnapshot(task.id, 20))).requestResponses).toMatchObject([{ state: 'uncertain' }])
      await expect(run(store.recordRequestResponse({ ...response, commandId: 'respond-2' }))).rejects.toMatchObject({
        code: 'stale-request',
      })
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'resolved',
          occurredAt: command.issuedAt,
          event: { kind: 'requestResolved', requestId: 'approval-1', decision: { kind: 'approve' } },
        }),
      )
      await expect(run(store.recordRequestResponse({ ...response, commandId: 'respond-3' }))).rejects.toMatchObject({
        code: 'stale-request',
      })
    })
  })

  it('commits a run once and replays client intent with regenerated server metadata', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      expect(await run(store.beginRun(command))).toMatchObject({ commandId: 'cmd-1', runId: 'run-1', replayed: false })
      expect(
        await run(
          store.beginRun({
            ...command,
            issuedAt: '2026-10-30T12:00:00Z',
            runId: 'regenerated-run' as never,
            provisionalAgentSessionId: 'regenerated-session',
          }),
        ),
      ).toEqual({ commandId: command.commandId, runId: command.runId, acceptedAt: command.issuedAt, replayed: true })
      await expect(run(store.beginRun({ ...command, prompt: 'Different prompt' }))).rejects.toMatchObject({
        code: 'command-conflict',
      })
      const claim = await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      expect(claim.prompt).toBe('Fix the bug')
      expect(claim).toMatchObject({ projectId: project.id, workspacePath: checkout.path })
      await expect(run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:03Z'))).rejects.toMatchObject({
        code: 'admission-conflict',
      })
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:04Z'))).toBe(1)
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:05Z'))).toBe(0)
      const events = await run(store.pageEvents(0, 20))
      expect(events.events.map(event => event.kind)).toEqual(['runQueued', 'dispatchClaimed', 'runUncertain'])
      expect(events.highWatermark).toBe(3)
    })
  })

  it('rejects overlapping turns in the same Agent Session', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      await expect(
        run(store.beginRun({ ...command, commandId: 'cmd-2', runId: 'run-2' as never })),
      ).rejects.toMatchObject({ code: 'admission-conflict' })
    })
  })

  it('releases retired reservations explicitly without changing uncertain history or admitting two live writers', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      const owner = await run(store.acquireOwnerEpoch('2026-10-29T10:00:03Z'))
      await expect(run(store.releaseRetiredDispatches(7))).rejects.toMatchObject({ code: 'stale-epoch' })
      await run(store.releaseRetiredDispatches(owner.ownerEpoch))
      const next = {
        ...command,
        commandId: 'after-cleanup',
        runId: 'run-after-cleanup' as never,
        provisionalAgentSessionId: 'session-after-cleanup',
      }
      await expect(run(store.beginRun(next))).resolves.toMatchObject({ runId: next.runId })
      await run(store.releaseRetiredDispatches(owner.ownerEpoch))
      await expect(
        run(store.beginRun({ ...next, commandId: 'concurrent', runId: 'concurrent' as never })),
      ).rejects.toMatchObject({ code: 'admission-conflict' })
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: command.runId, status: 'uncertain' })]),
      )
      await expect(run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:04Z'))).rejects.toMatchObject({
        code: 'stale-epoch',
      })
    })
  })

  it('releases an uncertain dispatch only for the owner that confirmed its native cleanup', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      await run(
        store.failDispatch(command.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:03Z',
          outcome: 'uncertain',
          reason: 'dispatch-uncertain',
        }),
      )
      await expect(run(store.releaseDispatchAfterCleanup(command.runId, 8))).rejects.toMatchObject({
        code: 'stale-epoch',
      })
      await run(store.releaseDispatchAfterCleanup(command.runId, 7))
      await expect(
        run(store.beginRun({ ...command, commandId: 'another-send', runId: 'another-run' as never })),
      ).resolves.toMatchObject({ replayed: false })
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: command.runId, status: 'uncertain' })]),
      )
    })
  })

  it('admits concurrent Conversations using the same stored checkout path', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const otherProject = { ...project, id: 'p-2' as never, repositoryIdentity: 'repo:two' }
      const otherCheckout = { ...checkout, id: 'co-2' as never }
      const otherTask = { ...task, id: 't-2' as never, projectId: otherProject.id }
      const otherConversation = { ...conversation, id: 'c-2' as never }
      await run(store.registerProject({ project: otherProject, mainCheckout: otherCheckout }))
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))
      await run(store.beginRun(command))

      const second = {
        ...command,
        commandId: 'cmd-same-path',
        runId: 'run-same-path' as never,
        taskId: otherTask.id,
        conversationId: otherConversation.id,
        checkoutId: otherCheckout.id,
        provisionalAgentSessionId: 'session-same-path',
      }
      await expect(run(store.beginRun(second))).resolves.toMatchObject({ runId: second.runId })
      await expect(run(store.claimDispatch(second.runId, 7, '2026-10-29T10:00:02Z'))).resolves.toMatchObject({
        workspacePath: checkout.path,
      })
    })
  })

  it('admits concurrent Tasks in one Workspace Checkout', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const otherTask = { ...task, id: 't-2' as never }
      const otherConversation = { ...conversation, id: 'c-2' as never }
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      const second = {
        ...command,
        commandId: 'cmd-2',
        runId: 'run-2' as never,
        taskId: otherTask.id,
        conversationId: otherConversation.id,
        provisionalAgentSessionId: 'session-2',
      }
      await expect(run(store.beginRun(second))).resolves.toMatchObject({ runId: second.runId })
      await expect(run(store.claimDispatch(second.runId, 7, '2026-10-29T10:00:02Z'))).resolves.toMatchObject({
        checkoutId: checkout.id,
      })
    })
  })

  it('reserves a provisional Agent Session before native acknowledgement across checkouts', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const otherProject = { ...project, id: 'p-2' as never, repositoryIdentity: 'repo:two' }
      const otherCheckout = { ...checkout, id: 'co-2' as never, path: 'C:/other-repo' }
      const otherTask = { ...task, id: 't-2' as never, projectId: otherProject.id }
      const otherConversation = { ...conversation, id: 'c-2' as never }
      await run(store.registerProject({ project: otherProject, mainCheckout: otherCheckout }))
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))
      await run(store.beginRun(command))

      await expect(
        run(
          store.beginRun({
            ...command,
            commandId: 'cmd-2',
            runId: 'run-2' as never,
            taskId: otherTask.id,
            conversationId: otherConversation.id,
            checkoutId: otherCheckout.id,
          }),
        ),
      ).rejects.toMatchObject({ code: 'admission-conflict' })
      expect((await run(store.pageEvents(0, 20))).events).toHaveLength(1)
    })
  })

  it('scopes native session identity to its driver connection', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      await run(
        store.acknowledgeDispatch(command.runId, {
          ownerEpoch: 7,
          nativeSessionId: 'native-shared',
          acknowledgedAt: '2026-10-29T10:00:03Z',
        }),
      )

      const otherProject = { ...project, id: 'p-2' as never, repositoryIdentity: 'repo:two' }
      const otherCheckout = { ...checkout, id: 'co-2' as never, path: 'C:/other-repo' }
      const otherTask = { ...task, id: 't-2' as never, projectId: otherProject.id }
      const otherConversation = { ...conversation, id: 'c-2' as never }
      await run(store.registerProject({ project: otherProject, mainCheckout: otherCheckout }))
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))

      const otherConnectionCommand = {
        ...command,
        commandId: 'cmd-connection-2',
        runId: 'run-connection-2' as never,
        taskId: otherTask.id,
        conversationId: otherConversation.id,
        checkoutId: otherCheckout.id,
        provisionalAgentSessionId: 'session-connection-2',
        connectionId: 'conn-2',
      }
      await run(store.beginRun(otherConnectionCommand))
      await run(store.claimDispatch(otherConnectionCommand.runId, 8, '2026-10-29T10:00:04Z'))
      await run(
        store.acknowledgeDispatch(otherConnectionCommand.runId, {
          ownerEpoch: 8,
          nativeSessionId: 'native-shared',
          acknowledgedAt: '2026-10-29T10:00:05Z',
        }),
      )

      const conflictingProject = { ...project, id: 'p-3' as never, repositoryIdentity: 'repo:three' }
      const conflictingCheckout = { ...checkout, id: 'co-3' as never, path: 'C:/third-repo' }
      const conflictingTask = { ...task, id: 't-3' as never, projectId: conflictingProject.id }
      const conflictingConversation = { ...conversation, id: 'c-3' as never }
      await run(store.registerProject({ project: conflictingProject, mainCheckout: conflictingCheckout }))
      await run(store.createTask({ task: conflictingTask, conversation: conflictingConversation }))

      const conflictingCommand = {
        ...command,
        commandId: 'cmd-connection-2-conflict',
        runId: 'run-connection-2-conflict' as never,
        taskId: conflictingTask.id,
        conversationId: conflictingConversation.id,
        checkoutId: conflictingCheckout.id,
        provisionalAgentSessionId: 'session-connection-2-conflict',
        connectionId: 'conn-2',
      }
      await run(store.beginRun(conflictingCommand))
      await run(store.claimDispatch(conflictingCommand.runId, 9, '2026-10-29T10:00:06Z'))
      await expect(
        run(
          store.acknowledgeDispatch(conflictingCommand.runId, {
            ownerEpoch: 9,
            nativeSessionId: 'native-shared',
            acknowledgedAt: '2026-10-29T10:00:07Z',
          }),
        ),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
    })
  })

  it('rejects a known native-session resume under a different owner before creating an intent', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const ownerCommand = { ...command, nativeSessionId: 'native-owner' }
      await run(store.beginRun(ownerCommand))
      await run(store.claimDispatch(ownerCommand.runId, 7, '2026-10-29T10:00:02Z'))
      await run(
        store.acknowledgeDispatch(ownerCommand.runId, {
          ownerEpoch: 7,
          nativeSessionId: 'native-owner',
          acknowledgedAt: '2026-10-29T10:00:03Z',
        }),
      )

      const otherProject = { ...project, id: 'p-2' as never, repositoryIdentity: 'repo:two' }
      const otherCheckout = { ...checkout, id: 'co-2' as never, path: 'C:/other-repo' }
      const otherTask = { ...task, id: 't-2' as never, projectId: otherProject.id }
      const otherConversation = { ...conversation, id: 'c-2' as never }
      await run(store.registerProject({ project: otherProject, mainCheckout: otherCheckout }))
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))

      await expect(
        run(
          store.beginRun({
            ...ownerCommand,
            commandId: 'cmd-wrong-native-owner',
            runId: 'run-wrong-native-owner' as never,
            taskId: otherTask.id,
            conversationId: otherConversation.id,
            checkoutId: otherCheckout.id,
            provisionalAgentSessionId: 'session-wrong-native-owner',
          }),
        ),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
      expect((await run(store.pageEvents(0, 20))).events).toHaveLength(3)
    })
  })

  it('rejects claims from a recovered worker epoch after reopening with a pending intent', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-store-'))
    const filename = join(directory, 'workspace.sqlite')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))

    try {
      let store = await runtime.runPromise(WorkspaceStore)
      let run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await run(store.beginRun(command))
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:02Z'))).toBe(0)

      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)
      run = effect => runtime.runPromise(effect)

      await expect(run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:03Z'))).rejects.toMatchObject({
        code: 'stale-epoch',
      })
      expect((await run(store.claimDispatch(command.runId, 8, '2026-10-29T10:00:04Z'))).ownerEpoch).toBe(8)
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects non-positive or fractional worker epochs at the store boundary', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))

      await expect(run(store.recoverWorker(0, '2026-10-29T10:00:02Z'))).rejects.toMatchObject({
        code: 'invalid-data',
      })
      await expect(run(store.recoverWorker(-1, '2026-10-29T10:00:02Z'))).rejects.toMatchObject({
        code: 'invalid-data',
      })
      await expect(run(store.recoverWorker(1.5, '2026-10-29T10:00:02Z'))).rejects.toMatchObject({
        code: 'invalid-data',
      })
      await expect(run(store.claimDispatch(command.runId, 0, '2026-10-29T10:00:03Z'))).rejects.toMatchObject({
        code: 'invalid-data',
      })
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:04Z'))
      await expect(
        run(
          store.acknowledgeDispatch(command.runId, {
            ownerEpoch: 0,
            nativeSessionId: 'native-valid-epoch',
            acknowledgedAt: '2026-10-29T10:00:05Z',
          }),
        ),
      ).rejects.toMatchObject({ code: 'invalid-data' })
      await run(
        store.acknowledgeDispatch(command.runId, {
          ownerEpoch: 7,
          nativeSessionId: 'native-valid-epoch',
          acknowledgedAt: '2026-10-29T10:00:06Z',
        }),
      )
    })
  })

  it('fails closed when its persisted owner epoch exceeds the safe integer range', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-corrupt-epoch-'))
    const filename = join(directory, 'workspace.sqlite')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_worker_epoch SET allocated_epoch = ${Number.MAX_SAFE_INTEGER + 1} WHERE singleton = 1`
        }),
      )
      await expect(runtime.runPromise(store.acquireOwnerEpoch('2026-10-29T10:00:00Z'))).rejects.toMatchObject({
        _tag: 'WorkspaceStoreError',
        code: 'invalid-data',
      })
    } finally {
      await writer.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('maps malformed stored task JSON to invalid-data when reading a snapshot', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-store-'))
    const filename = join(directory, 'workspace.sqlite')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)

      const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
      try {
        await writer.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`UPDATE workspace_task SET payload = '{' WHERE id = ${task.id}`
          }),
        )
      } finally {
        await writer.dispose()
      }

      await expect(run(store.readTaskSnapshot(task.id, 10))).rejects.toMatchObject({ code: 'invalid-data' })
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects corrupted nested driver events without returning stored content', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-event-'))
    const filename = join(directory, 'workspace.sqlite')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const secret = 'private event text that must not leak'
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'corrupted-event',
          occurredAt: command.issuedAt,
          event: { kind: 'textDelta', text: 'valid before corruption' },
        }),
      )
      const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
      try {
        await writer.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`UPDATE workspace_execution_event SET payload = ${JSON.stringify({ eventId: 'corrupted-event', event: { kind: 'unknownDriverEvent', private: secret } })} WHERE kind = 'driverEvent'`
          }),
        )
      } finally {
        await writer.dispose()
      }
      const corruptReads: ReadonlyArray<Effect.Effect<unknown, WorkspaceStoreError>> = [
        store.pageEvents(0, 50),
        store.readConversationPage(conversation.id, 0, 50),
      ]
      for (const read of corruptReads) {
        const error = await run(Effect.flip(read))
        expect(error).toMatchObject({ code: 'invalid-data' })
        expect(JSON.stringify(error)).not.toContain(secret)
      }
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('recovers a claimed intent after reopening without allowing a resend or overlapping start', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-store-'))
    const filename = join(directory, 'workspace.sqlite')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))

    try {
      let store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))

      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)

      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:03Z'))).toBe(1)
      await expect(run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:04Z'))).rejects.toMatchObject({
        code: 'stale-epoch',
      })
      await expect(
        run(
          store.beginRun({
            ...command,
            commandId: 'cmd-after-recovery',
            runId: 'run-after-recovery' as never,
            provisionalAgentSessionId: 'session-after-recovery',
          }),
        ),
      ).rejects.toMatchObject({ code: 'admission-conflict' })
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('retires a worker with completed and active runs from the same epoch', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const completedCommand = {
        ...command,
        commandId: 'cmd-completed-same-epoch',
        runId: 'run-completed-same-epoch' as never,
        provisionalAgentSessionId: 'session-completed-same-epoch',
      }
      await acceptRun(store, run, completedCommand, 7)
      await run(
        store.recordDriverEvent(completedCommand.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-completed-same-epoch',
          occurredAt: '2026-10-29T10:00:04Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )

      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:05Z'))

      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:06Z'))).toBe(1)
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: expect.arrayContaining([
          expect.objectContaining({ id: completedCommand.runId, status: 'completed' }),
          expect.objectContaining({ id: command.runId, status: 'uncertain' }),
        ]),
      })
    })
  })

  it('deduplicates driver events by run and event ID and rejects changed payloads', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      const eventCommand = {
        ownerEpoch: 7,
        generation: 1,
        eventId: 'event-1',
        occurredAt: '2026-10-29T10:00:04Z',
        event: { kind: 'textDelta' as const, text: 'hello', itemId: 'item-1' },
      }

      const first = await run(store.recordDriverEvent(command.runId, eventCommand))
      const replay = await run(store.recordDriverEvent(command.runId, eventCommand))
      expect(replay).toEqual(first)
      expect(first.data).toEqual({ eventId: 'event-1', event: eventCommand.event })
      await expect(
        run(
          store.recordDriverEvent(command.runId, {
            ...eventCommand,
            event: { ...eventCommand.event, text: 'changed' },
          }),
        ),
      ).rejects.toMatchObject({ code: 'command-conflict' })

      const events = await run(store.pageEvents(0, 20))
      expect(events.events.filter(event => event.kind === 'driverEvent')).toHaveLength(1)
    })
  })

  it('rejects stale worker epochs and generations before event replay', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      const eventCommand = {
        ownerEpoch: 7,
        generation: 1,
        eventId: 'event-stale',
        occurredAt: '2026-10-29T10:00:04Z',
        event: { kind: 'nativeNotice' as const, message: 'notice' },
      }

      await expect(
        run(store.recordDriverEvent(command.runId, { ...eventCommand, generation: 2 })),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
      await run(store.recordDriverEvent(command.runId, eventCommand))
      await expect(
        run(store.recordDriverEvent(command.runId, { ...eventCommand, generation: 2 })),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
      await expect(
        run(store.recordDriverEvent(command.runId, { ...eventCommand, ownerEpoch: 6 })),
      ).rejects.toMatchObject({ code: 'stale-epoch' })
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:05Z'))).toBe(1)
      await expect(run(store.recordDriverEvent(command.runId, eventCommand))).rejects.toMatchObject({
        code: 'stale-epoch',
      })
    })
  })

  it('completes a turn atomically, releases its checkout, and keeps the run immutable', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      await expect(
        run(
          store.recordDriverEvent(command.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: 'event-wrong-turn',
            occurredAt: '2026-10-29T10:00:04Z',
            event: { kind: 'turnCompleted', nativeTurnId: 'different-turn' },
          }),
        ),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
      const terminalEvent = {
        ownerEpoch: 7,
        generation: 1,
        eventId: 'event-complete',
        occurredAt: '2026-10-29T10:00:04Z',
        event: { kind: 'turnCompleted' as const, nativeTurnId: 'native-turn-1' },
      }
      const committed = await run(store.recordDriverEvent(command.runId, terminalEvent))
      expect(committed.kind).toBe('driverEvent')
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ id: command.runId, status: 'completed' })],
      })

      await expect(
        run(
          store.recordDriverEvent(command.runId, {
            ...terminalEvent,
            eventId: 'event-after-terminal',
            event: { kind: 'turnFailed', nativeTurnId: 'native-turn-1', message: 'late failure' },
          }),
        ),
      ).rejects.toMatchObject({ code: 'invalid-transition' })

      await run(
        store.beginRun({
          ...command,
          commandId: 'cmd-after-completion',
          runId: 'run-after-completion' as never,
          provisionalAgentSessionId: 'session-after-completion',
        }),
      )
    })
  })

  it('persists interrupt intent and preserves it across pending and resolved requests', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      for (let index = 0; index < 40; index += 1) {
        await run(
          store.recordDriverEvent(command.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: `event-delta-${index}`,
            occurredAt: '2026-10-29T10:00:04Z',
            event: { kind: 'textDelta', text: `chunk-${index}`, itemId: 'item-1' },
          }),
        )
      }
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-request-pending-before-interrupt',
          occurredAt: '2026-10-29T10:00:04Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'request-before-interrupt',
              runId: command.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'approval',
              prompt: 'Allow action?',
              questions: [],
            },
          },
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'awaitingInput' })],
      })
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-second-request-pending-before-interrupt',
          occurredAt: '2026-10-29T10:00:05Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'request-second-before-interrupt',
              runId: command.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'question',
              prompt: 'Choose an option',
              questions: [],
            },
          },
        }),
      )
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-request-resolved-before-interrupt',
          occurredAt: '2026-10-29T10:00:05Z',
          event: {
            kind: 'requestResolved',
            requestId: 'request-before-interrupt',
            decision: { kind: 'approve' },
          },
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'awaitingInput' })],
      })
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-second-request-resolved-before-interrupt',
          occurredAt: '2026-10-29T10:00:06Z',
          event: {
            kind: 'requestResolved',
            requestId: 'request-second-before-interrupt',
            decision: { kind: 'answers', answers: {} },
          },
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'running' })],
      })
      await run(store.requestInterrupt(command.runId, 7, '2026-10-29T10:00:04Z'))
      await run(store.requestInterrupt(command.runId, 7, '2026-10-29T10:00:05Z'))
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'interruptRequested' })],
      })

      const pendingEvent = {
        ownerEpoch: 7,
        generation: 1,
        eventId: 'event-request-pending',
        occurredAt: '2026-10-29T10:00:06Z',
        event: {
          kind: 'requestPending' as const,
          request: {
            requestId: 'request-1',
            runId: command.runId,
            sessionId: 'session-1' as never,
            generation: 1,
            kind: 'approval' as const,
            prompt: 'Allow action?',
            questions: [],
          },
        },
      }
      await expect(
        run(
          store.recordDriverEvent(command.runId, {
            ...pendingEvent,
            event: { ...pendingEvent.event, request: { ...pendingEvent.event.request, runId: 'other-run' as never } },
          }),
        ),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
      await run(store.recordDriverEvent(command.runId, pendingEvent))
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-request-resolved',
          occurredAt: '2026-10-29T10:00:07Z',
          event: { kind: 'requestResolved', requestId: 'request-1', decision: { kind: 'approve' } },
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'interruptRequested' })],
      })

      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-interrupted',
          occurredAt: '2026-10-29T10:00:08Z',
          event: { kind: 'turnInterrupted', nativeTurnId: 'native-turn-1' },
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'interrupted' })],
      })
    })
  })

  it('backfills pending driver requests when upgrading an existing workspace database', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-store-'))
    const filename = join(directory, 'workspace.sqlite')
    let runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))

    try {
      let store = await runtime.runPromise(WorkspaceStore)
      let run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-request-before-upgrade',
          occurredAt: '2026-10-29T10:00:04Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'request-before-upgrade',
              runId: command.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'approval',
              prompt: 'Allow action?',
              questions: [],
            },
          },
        }),
      )
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-resolved-request-pending-before-upgrade',
          occurredAt: '2026-10-29T10:00:05Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'request-resolved-before-upgrade',
              runId: command.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'approval',
              prompt: 'Allow action?',
              questions: [],
            },
          },
        }),
      )
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-resolved-request-before-upgrade',
          occurredAt: '2026-10-29T10:00:06Z',
          event: {
            kind: 'requestResolved',
            requestId: 'request-resolved-before-upgrade',
            decision: { kind: 'approve' },
          },
        }),
      )

      const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
      try {
        await writer.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`DROP TABLE workspace_driver_request_state`
            yield* sql`DROP TABLE workspace_request_response_intent`
            yield* sql`DROP TABLE workspace_steer_intent`
            yield* sql`DROP TABLE workspace_follow_up_queue`
            yield* sql`ALTER TABLE workspace_command_receipt DROP COLUMN promotion_payload`
            yield* sql`ALTER TABLE workspace_dispatch_intent DROP COLUMN attachments`
            yield* sql`ALTER TABLE workspace_dispatch_intent DROP COLUMN config_values`
            yield* sql`ALTER TABLE workspace_dispatch_intent DROP COLUMN access_mode`
            yield* sql`ALTER TABLE workspace_message DROP COLUMN attachments`
            yield* sql`ALTER TABLE workspace_agent_session DROP COLUMN capabilities`
            yield* sql`DROP TABLE IF EXISTS workspace_delegation`
            yield* sql`ALTER TABLE workspace_message DROP COLUMN delegation_id`
            yield* sql`ALTER TABLE workspace_message DROP COLUMN origin`
            yield* sql`DROP INDEX index_side_chat_bring_back_pending`
            yield* sql`DROP TABLE workspace_side_chat_bring_back`
            yield* sql`DROP INDEX index_tasks_by_project_listed`
            yield* sql`ALTER TABLE workspace_task DROP COLUMN side_chat`
            yield* sql`DELETE FROM watchtower_sql_migrations WHERE migration_id >= 5`
            yield* sql`ALTER TABLE workspace_worker_epoch DROP COLUMN allocated_epoch`
          }),
        )
      } finally {
        await writer.dispose()
      }

      await runtime.dispose()
      runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      store = await runtime.runPromise(WorkspaceStore)
      run = effect => runtime.runPromise(effect)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'event-request-after-upgrade',
          occurredAt: '2026-10-29T10:00:05Z',
          event: { kind: 'requestResolved', requestId: 'request-before-upgrade', decision: { kind: 'approve' } },
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ id: command.runId, status: 'running' })],
      })
      await expect(
        run(
          store.recordDriverEvent(command.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: 'event-duplicate-resolution-after-upgrade',
            occurredAt: '2026-10-29T10:00:06Z',
            event: {
              kind: 'requestResolved',
              requestId: 'request-resolved-before-upgrade',
              decision: { kind: 'approve' },
            },
          }),
        ),
      ).rejects.toMatchObject({ code: 'membership-conflict' })
    } finally {
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('persists an interrupt request before native dispatch acknowledgement', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      await run(store.requestInterrupt(command.runId, 7, '2026-10-29T10:00:03Z'))
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'interruptRequested' })],
      })

      await run(
        store.acknowledgeDispatch(command.runId, {
          ownerEpoch: 7,
          nativeSessionId: 'native-session-1',
          nativeTurnId: 'native-turn-1',
          acknowledgedAt: '2026-10-29T10:00:04Z',
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ status: 'interruptRequested', startedAt: '2026-10-29T10:00:04Z' })],
      })
    })
  })

  it('distinguishes definite launch failures from ambiguous post-submit failures', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const failedCommand = { ...command, runId: 'run-launch-failed' as never }
      await run(store.beginRun({ ...failedCommand, commandId: 'cmd-launch-failed' }))
      await run(store.claimDispatch(failedCommand.runId, 7, '2026-10-29T10:00:02Z'))
      const launchFailure = {
        ownerEpoch: 7,
        occurredAt: '2026-10-29T10:00:03Z',
        outcome: 'failed' as const,
        reason: 'launch-failed' as const,
      }
      await run(store.failDispatch(failedCommand.runId, launchFailure))
      await run(store.failDispatch(failedCommand.runId, launchFailure))
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ id: failedCommand.runId, status: 'failed', failure: 'launch-failed' })],
      })

      const uncertainCommand = {
        ...command,
        commandId: 'cmd-stream-ended',
        runId: 'run-stream-ended' as never,
        provisionalAgentSessionId: 'session-stream-ended',
      }
      await acceptRun(store, run, uncertainCommand, 8)
      await run(
        store.failDispatch(uncertainCommand.runId, {
          ownerEpoch: 8,
          occurredAt: '2026-10-29T10:00:04Z',
          outcome: 'failed',
          reason: 'event-stream-ended',
        }),
      )
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: expect.arrayContaining([
          expect.objectContaining({ id: uncertainCommand.runId, status: 'uncertain', failure: 'event-stream-ended' }),
        ]),
      })
      await expect(
        run(
          store.beginRun({
            ...command,
            commandId: 'cmd-after-uncertain',
            runId: 'run-after-uncertain' as never,
            provisionalAgentSessionId: 'session-after-uncertain',
          }),
        ),
      ).rejects.toMatchObject({ code: 'admission-conflict' })
    })
  })

  it('does not keep settled uncertain Runs in Task and project attention', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const uncertainCommand = {
        ...command,
        commandId: 'cmd-old-uncertain',
        runId: 'run-old-uncertain' as never,
        provisionalAgentSessionId: 'session-old-uncertain',
      }
      await acceptRun(store, run, uncertainCommand, 7)
      await run(
        store.failDispatch(uncertainCommand.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:04Z',
          outcome: 'uncertain',
          reason: 'event-stream-ended',
        }),
      )
      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [{ runtime: { attentionCount: 1, workingCount: 0 } }],
      })
      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [{ runtime: { runStatus: 'uncertain' } }],
      })
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.runs[0]).toMatchObject({ id: uncertainCommand.runId, status: 'uncertain' })
      await run(store.releaseDispatchAfterCleanup(uncertainCommand.runId, 7))

      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [{ runtime: { attentionCount: 0, workingCount: 0 } }],
      })
      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [{ runtime: { runStatus: null } }],
      })

      const newerCommand = {
        ...command,
        commandId: 'cmd-new-completed',
        runId: 'run-new-completed' as never,
        provisionalAgentSessionId: 'session-new-completed',
        issuedAt: '2026-10-29T10:01:00Z',
      }
      await acceptRun(store, run, newerCommand, 8)
      await run(
        store.recordDriverEvent(newerCommand.runId, {
          ownerEpoch: 8,
          generation: 1,
          eventId: 'new-completed',
          occurredAt: '2026-10-29T10:01:03Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )

      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [{ runtime: { runStatus: null, pendingRequestKind: null, latestRun: { runId: newerCommand.runId } } }],
      })
      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [{ runtime: { attentionCount: 0, workingCount: 0 } }],
      })
    })
  })

  it('keeps an unsettled uncertain Run visible when a newer Run completed on another checkout', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const otherCheckout = {
        id: 'co-other' as never,
        projectId: project.id,
        kind: 'worktree' as const,
        path: 'C:/repo/worktree',
        branch: 'watchtower/worktree',
        createdAt: '2026-10-29T10:00:00Z',
      }
      await run(store.registerCheckout({ commandId: 'register-other-checkout', checkout: otherCheckout }))

      const uncertainCommand = {
        ...command,
        commandId: 'cmd-unsettled-old',
        runId: 'run-unsettled-old' as never,
        provisionalAgentSessionId: 'session-unsettled-old',
      }
      await acceptRun(store, run, uncertainCommand, 7)
      await run(
        store.failDispatch(uncertainCommand.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:04Z',
          outcome: 'uncertain',
          reason: 'event-stream-ended',
        }),
      )

      const newerCommand = {
        ...command,
        commandId: 'cmd-new-other-checkout',
        runId: 'run-new-other-checkout' as never,
        checkoutId: otherCheckout.id,
        provisionalAgentSessionId: 'session-new-other-checkout',
        issuedAt: '2026-10-29T10:01:00Z',
      }
      await acceptRun(store, run, newerCommand, 8, 'native-session-other-checkout')
      await run(
        store.recordDriverEvent(newerCommand.runId, {
          ownerEpoch: 8,
          generation: 1,
          eventId: 'new-other-checkout-completed',
          occurredAt: '2026-10-29T10:01:03Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )

      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [{ runtime: { attentionCount: 1, workingCount: 0 } }],
      })
      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [{ runtime: { runStatus: 'uncertain' } }],
      })
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.runs[0]).toMatchObject({ id: uncertainCommand.runId, status: 'uncertain' })
    })
  })

  it('settles an initially pending launch failure idempotently and releases its checkout', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.beginRun(command))
      const launchFailure = {
        ownerEpoch: 7,
        occurredAt: '2026-10-29T10:00:02Z',
        outcome: 'failed' as const,
        reason: 'launch-failed' as const,
      }

      await run(store.failDispatch(command.runId, launchFailure))
      await run(store.failDispatch(command.runId, launchFailure))
      expect(await run(store.readTaskSnapshot(task.id, 10))).toMatchObject({
        runs: [expect.objectContaining({ id: command.runId, status: 'failed', failure: 'launch-failed' })],
      })
      await run(
        store.beginRun({
          ...command,
          commandId: 'cmd-after-pending-launch-failure',
          runId: 'run-after-pending-launch-failure' as never,
          provisionalAgentSessionId: 'session-after-pending-launch-failure',
        }),
      )
    })
  })

  it('pages projects and project tasks by stable IDs and returns stored checkout identities', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(
        store.registerProject({
          project: { ...project, id: 'p-2' as never, repositoryIdentity: 'repo:two' },
          mainCheckout: { ...checkout, id: 'co-2' as never, path: 'C:/other/Project' },
        }),
      )
      await run(
        store.createTask({
          task: { ...task, id: 't-2' as never },
          conversation: { ...conversation, id: 'c-2' as never },
        }),
      )
      const page = await run(store.listProjects({ limit: 1 }))
      expect(page).toMatchObject({
        total: 2,
        nextAfterId: 'p-1',
        items: [{ repositoryIdentity: 'repo:one', runtime: { attentionCount: 0, workingCount: 0 } }],
      })
      await expect(run(store.listProjects({ afterId: page.nextAfterId ?? undefined }))).resolves.toMatchObject({
        items: [{ id: 'p-2' }],
      })
      await expect(run(store.getProject(project.id))).resolves.toMatchObject({
        project: { id: 'p-1' },
        mainCheckout: { id: 'co-1', kind: 'main', path: 'C:/repo' },
        otherCheckouts: [],
      })
      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [
          { id: task.id, status: 'open' },
          { id: 't-2', status: 'open' },
        ],
      })
      await expect(run(store.readTaskDetail(task.id))).resolves.toMatchObject({
        task: { id: task.id, projectId: project.id, status: 'open' },
        conversations: [{ id: conversation.id, taskId: task.id }],
      })
      await expect(run(store.listTasks('missing-project' as never))).rejects.toMatchObject({ code: 'not-found' })
    })
  })

  it('orders Task pages by latest task or execution activity and keeps the afterId cursor stable', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      for (const id of ['t-2', 't-3']) {
        await run(
          store.createTask({
            task: { ...task, id: id as never },
            conversation: { ...conversation, id: `c-${id}` as never },
          }),
        )
      }
      await run(
        store.renameTask({
          commandId: 'rename-t1',
          taskId: task.id,
          title: 'Task one',
          updatedAt: '2026-10-29T10:03:00Z',
        }),
      )
      await run(
        store.renameTask({
          commandId: 'rename-t2',
          taskId: 't-2' as never,
          title: 'Task two',
          updatedAt: '2026-10-29T10:04:00Z',
        }),
      )
      await run(
        store.renameTask({
          commandId: 'rename-t3',
          taskId: 't-3' as never,
          title: 'Task three',
          updatedAt: '2026-10-29T10:03:00Z',
        }),
      )
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'task-list-recent-activity',
          occurredAt: '2026-10-29T10:05:00Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )

      const first = await run(store.listTasks(project.id, { limit: 1 }))
      expect(first).toMatchObject({
        total: 3,
        items: [{ id: task.id, runtime: { lastActivityAt: '2026-10-29T10:05:00Z' } }],
        nextAfterId: task.id,
      })
      const second = await run(store.listTasks(project.id, { limit: 1, afterId: first.nextAfterId ?? undefined }))
      expect(second).toMatchObject({ items: [{ id: 't-2' }], nextAfterId: 't-2' })
      const third = await run(store.listTasks(project.id, { limit: 1, afterId: second.nextAfterId ?? undefined }))
      expect(third).toMatchObject({ items: [{ id: 't-3' }], nextAfterId: null })
    })
  })

  it('includes compact live Run and pending request state in Task pages', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(
        store.registerProject({
          project: { ...project, id: 'p-working' as never, repositoryIdentity: 'repo:working' },
          mainCheckout: { ...checkout, id: 'co-working' as never, path: 'C:/working', branch: 'feature/sidebar' },
        }),
      )
      await run(
        store.createTask({
          task: { ...task, id: 't-working' as never, projectId: 'p-working' as never, title: 'Working' },
          conversation: { ...conversation, id: 'c-working' as never, title: 'Working' },
        }),
      )
      const workingRun = {
        ...command,
        commandId: 'cmd-sidebar-working',
        runId: 'run-sidebar-working' as never,
        taskId: 't-working' as never,
        conversationId: 'c-working' as never,
        checkoutId: 'co-working' as never,
        provisionalAgentSessionId: 'session-sidebar-working',
        modelId: 'model-sidebar',
        modeId: 'high',
      }
      await acceptRun(store, run, workingRun, 7, 'native-working')
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'sidebar-approval',
          occurredAt: '2026-10-29T10:00:04Z',
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'sidebar-request',
              runId: command.runId,
              generation: 1,
              kind: 'approval',
              prompt: 'Allow this action?',
              options: [],
              questions: [],
            },
          },
        }),
      )

      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [
          {
            id: task.id,
            runtime: {
              runStatus: 'awaitingInput',
              pendingRequestKind: 'approval',
              latestRun: {
                runId: command.runId,
                driverId: command.driverId,
                connectionId: command.connectionId,
                modelId: null,
                branch: null,
                activityAt: '2026-10-29T10:00:04Z',
              },
            },
          },
        ],
      })
      await expect(run(store.listTasks('p-working' as never))).resolves.toMatchObject({
        items: [
          {
            id: 't-working',
            runtime: {
              latestRun: {
                runId: workingRun.runId,
                driverId: workingRun.driverId,
                connectionId: workingRun.connectionId,
                modelId: 'model-sidebar',
                branch: 'feature/sidebar',
              },
            },
          },
        ],
      })
      expect((await run(store.readTaskSnapshot('t-working' as never, 10))).runContexts).toMatchObject([
        { runId: workingRun.runId, modelId: 'model-sidebar', modeId: 'high' },
      ])
      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [
          { id: project.id, runtime: { attentionCount: 1, workingCount: 0 } },
          { id: 'p-working', runtime: { attentionCount: 0, workingCount: 1 } },
        ],
      })

      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'sidebar-approval-resolved',
          occurredAt: '2026-10-29T10:00:05Z',
          event: { kind: 'requestResolved', requestId: 'sidebar-request', decision: { kind: 'approve' } },
        }),
      )
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'sidebar-run-completed',
          occurredAt: '2026-10-29T10:00:06Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )

      await expect(run(store.listTasks(project.id))).resolves.toMatchObject({
        items: [
          {
            id: task.id,
            runtime: {
              runStatus: null,
              pendingRequestKind: null,
              latestRun: {
                runId: command.runId,
                driverId: command.driverId,
                connectionId: command.connectionId,
                modelId: null,
                branch: null,
                activityAt: '2026-10-29T10:00:06Z',
              },
            },
          },
        ],
      })
      await expect(run(store.listTasks('p-working' as never))).resolves.toMatchObject({
        items: [{ id: 't-working', runtime: { runStatus: 'running', pendingRequestKind: null } }],
      })
      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [
          { id: project.id, runtime: { attentionCount: 0, workingCount: 0 } },
          { id: 'p-working', runtime: { attentionCount: 0, workingCount: 1 } },
        ],
      })

      await run(
        store.recordDriverEvent(workingRun.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'sidebar-working-run-completed',
          occurredAt: '2026-10-29T10:00:07Z',
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn-1' },
        }),
      )
      await expect(run(store.listProjects())).resolves.toMatchObject({
        items: [
          { id: project.id, runtime: { attentionCount: 0, workingCount: 0 } },
          { id: 'p-working', runtime: { attentionCount: 0, workingCount: 0 } },
        ],
      })
    })
  })

  it('includes archived Tasks only when requested and keeps page totals and cursors consistent', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-workspace-archived-tasks-'))
    const filename = join(directory, 'workspace.sqlite')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await run(
        store.createTask({
          task: { ...task, id: 't-2' as never },
          conversation: { ...conversation, id: 'c-2' as never },
        }),
      )
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_task SET archived = 1 WHERE id = 't-2'`
        }),
      )

      await expect(run(store.listTasks(project.id, { limit: 1 }))).resolves.toMatchObject({
        total: 1,
        items: [{ id: 't-1' }],
        nextAfterId: null,
      })
      const firstArchivedPage = await run(store.listTasks(project.id, { limit: 1, includeArchived: true }))
      expect(firstArchivedPage).toMatchObject({ total: 2, items: [{ id: 't-1' }], nextAfterId: 't-1' })
      await expect(
        run(
          store.listTasks(project.id, {
            limit: 1,
            afterId: firstArchivedPage.nextAfterId ?? undefined,
            includeArchived: true,
          }),
        ),
      ).resolves.toMatchObject({ total: 2, items: [{ id: 't-2' }], nextAfterId: null })
    } finally {
      await writer.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps event pages within the byte budget and continues through a stable high watermark', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      const text = 'x'.repeat(512 * 1024)
      for (let index = 0; index < 8; index += 1)
        await run(
          store.recordDriverEvent(command.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: `large-${index}`,
            occurredAt: command.issuedAt,
            event: { kind: 'textDelta', text },
          }),
        )
      let cursor = 0
      let highWatermark: number | undefined
      const sequences: Array<number> = []
      let appended = false
      while (true) {
        const page = await run(store.pageEvents(cursor, 500, highWatermark))
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(3 * 1024 * 1024)
        highWatermark ??= page.highWatermark
        expect(page.highWatermark).toBe(highWatermark)
        sequences.push(...page.events.map(event => event.sequence))
        if (!page.hasMore) break
        expect(page.nextAfterSequence).not.toBeNull()
        cursor = page.nextAfterSequence ?? 0
        if (!appended) {
          appended = true
          await run(
            store.recordDriverEvent(command.runId, {
              ownerEpoch: 7,
              generation: 1,
              eventId: 'append-after-snapshot',
              occurredAt: command.issuedAt,
              event: { kind: 'textDelta', text: 'arrived after the page watermark' },
            }),
          )
        }
      }
      const transcript: Array<number> = []
      let firstUserMessage: string | undefined
      cursor = 0
      while (true) {
        const page = await run(store.readConversationPage(conversation.id, cursor, 500, highWatermark))
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(3 * 1024 * 1024)
        transcript.push(...page.items.map(item => item.event.sequence))
        firstUserMessage ??= page.items.find(item => item.userMessage)?.userMessage?.content
        if (!page.hasMore) break
        expect(page.nextAfterSequence).not.toBeNull()
        cursor = page.nextAfterSequence ?? 0
      }
      expect(sequences).toHaveLength(11)
      expect(new Set(sequences).size).toBe(11)
      expect(sequences.at(-1)).toBe(highWatermark)
      expect(transcript).toEqual(sequences)
      expect(firstUserMessage).toBe(command.prompt)
      await expect(run(store.pageEvents(highWatermark ?? 0, 500))).resolves.toMatchObject({
        events: [{ data: { eventId: 'append-after-snapshot' } }],
        hasMore: false,
      })
    })
  })

  it('returns exact native session IDs and complete pending request values from indexed state', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run, command, 7, 'native-exact-session')
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'pending-approval',
          occurredAt: command.issuedAt,
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'approval-1',
              runId: command.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'approval',
              prompt: 'Allow this exact operation?',
              questions: [],
              options: [{ id: 'allow-once', label: 'Allow once', scope: 'once', kind: 'allow' }],
            },
          },
        }),
      )
      await expect(run(store.listNativeAgentSessions(task.id))).resolves.toMatchObject({
        items: [
          {
            driverId: 'codex',
            connectionId: 'conn-1',
            nativeSessionId: 'native-exact-session',
            generation: 1,
            checkoutId: 'co-1',
          },
        ],
        total: 1,
        truncated: false,
        nextAfterId: null,
      })
      await expect(run(store.listPendingRuntimeRequests(task.id, 0, 50))).resolves.toMatchObject({
        total: 1,
        hasMore: false,
        items: [
          {
            runId: command.runId,
            request: {
              requestId: 'approval-1',
              prompt: 'Allow this exact operation?',
              options: [{ id: 'allow-once' }],
            },
          },
        ],
      })
    })
  })

  it('rejects unknown read resources and invalid cursors without changing durable state', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      const before = await run(store.readTaskSnapshot(task.id, 10))
      const reads: ReadonlyArray<Effect.Effect<unknown, WorkspaceStoreError>> = [
        store.getProject('missing' as never),
        store.listTasks('missing' as never),
        store.readTaskDetail('missing' as never),
        store.listNativeAgentSessions('missing' as never),
        store.listPendingRuntimeRequests('missing' as never, 0, 10),
        store.readConversationPage('missing' as never, 0, 10),
      ]
      for (const read of reads) await expect(run(read)).rejects.toMatchObject({ code: 'not-found' })
      const invalidReads: ReadonlyArray<Effect.Effect<unknown, WorkspaceStoreError>> = [
        store.listProjects({ limit: 51 }),
        store.getProject(project.id, { limit: 0 }),
        store.listTasks(project.id, { limit: 1.5 }),
        store.readTaskDetail(task.id, { limit: 51 }),
        store.listNativeAgentSessions(task.id, { limit: 0 }),
        store.listPendingRuntimeRequests(task.id, -1, 10),
        store.pageEvents(2, 10, 1),
        store.readConversationPage(conversation.id, 2, 10, 1),
        store.readConversationPage(conversation.id, 1, 10, undefined, { direction: 'backward' }),
        store.readConversationPage(conversation.id, 0, 10, 5, { direction: 'backward', beforeSequence: 6 }),
        store.readConversationPage(conversation.id, 0, 10, undefined, { beforeSequence: 1 }),
      ]
      for (const read of invalidReads) await expect(run(read)).rejects.toMatchObject({ code: 'invalid-data' })
      await run(store.listProjects())
      await run(store.getProject(project.id))
      await run(store.listTasks(project.id))
      await run(store.readTaskDetail(task.id))
      await run(store.listNativeAgentSessions(task.id))
      await run(store.listPendingRuntimeRequests(task.id, 0, 10))
      await run(store.pageEvents(0, 10))
      await run(store.readConversationPage(conversation.id, 0, 10))
      expect(await run(store.readTaskSnapshot(task.id, 10))).toEqual(before)
      expect((await run(store.acquireOwnerEpoch(command.issuedAt))).ownerEpoch).toBe(8)
    })
  })

  it('summarizes an oversized event and offers bounded, lossless payload retrieval', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await acceptRun(store, run)
      const text = 'large\\\u754c'.repeat(600_000)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'oversized',
          occurredAt: command.issuedAt,
          event: { kind: 'textDelta', text },
        }),
      )
      const page = await run(store.pageEvents(3, 10))
      expect(page.events).toHaveLength(1)
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(3 * 1024 * 1024)
      const event = page.events[0]
      expect(event).toMatchObject({ payloadTruncated: true, payloadRef: { kind: 'event', id: '4' } })
      if (!event?.payloadRef) throw new Error('Expected an oversized event payload reference')
      let json = ''
      let offset: number | null = 0
      while (offset !== null) {
        const chunk: WorkspacePayloadPage = await run(store.readWorkspacePayload(event.payloadRef, offset, 65536))
        expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThan(512 * 1024)
        json += chunk.json
        offset = chunk.nextAfterOffset
      }
      expect(JSON.parse(json)).toMatchObject({ data: { event: { kind: 'textDelta', text } } })
      expect((await run(store.readConversationPage(conversation.id, 3, 10))).items[0]?.event).toMatchObject({
        payloadRef: event.payloadRef,
      })
      const backward = await run(
        store.readConversationPage(conversation.id, 0, 10, undefined, { direction: 'backward' }),
      )
      expect(backward.items.find(item => item.event.sequence === event.sequence)?.event).toMatchObject({
        payloadRef: event.payloadRef,
      })
    })
  })

  it('traverses checkout and conversation details under both count and byte limits', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-detail-pages-'))
    const filename = join(directory, 'workspace.sqlite')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const large = 'd'.repeat(650 * 1024)
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          for (let index = 0; index < 7; index += 1) {
            const checkoutId = `other-${index}`
            yield* sql`INSERT INTO workspace_checkout (id, project_id, payload) VALUES (${checkoutId}, ${project.id}, ${JSON.stringify({ ...checkout, id: checkoutId, projectId: project.id, kind: 'worktree', path: large })})`
            const conversationId = `other-conversation-${index}`
            yield* sql`INSERT INTO workspace_conversation (id, task_id, payload) VALUES (${conversationId}, ${task.id}, ${JSON.stringify({ ...conversation, id: conversationId, taskId: task.id, title: large })})`
          }
        }),
      )
      const before = await run(store.readTaskSnapshot(task.id, 10))
      const checkoutIds: Array<string> = []
      let checkoutCursor: string | undefined
      let checkoutPages = 0
      do {
        const page = await run(store.getProject(project.id, { afterCheckoutId: checkoutCursor, limit: 50 }))
        expect(page.totalOtherCheckouts).toBe(7)
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(3 * 1024 * 1024)
        expect(page.otherCheckouts.length).toBeGreaterThan(0)
        checkoutIds.push(...page.otherCheckouts.map(item => item.id))
        checkoutCursor = page.nextAfterCheckoutId ?? undefined
        checkoutPages += 1
      } while (checkoutCursor)
      expect(checkoutPages).toBeGreaterThan(1)
      expect(checkoutIds).toEqual(['other-0', 'other-1', 'other-2', 'other-3', 'other-4', 'other-5', 'other-6'])
      const conversationIds: Array<string> = []
      let conversationCursor: string | undefined
      let conversationPages = 0
      do {
        const page = await run(store.readTaskDetail(task.id, { afterId: conversationCursor, limit: 50 }))
        expect(page.totalConversations).toBe(8)
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(3 * 1024 * 1024)
        expect(page.conversations.length).toBeGreaterThan(0)
        conversationIds.push(...page.conversations.map(item => item.id))
        conversationCursor = page.nextAfterConversationId ?? undefined
        conversationPages += 1
      } while (conversationCursor)
      expect(conversationPages).toBeGreaterThan(1)
      expect(conversationIds).toEqual([
        'c-1',
        'other-conversation-0',
        'other-conversation-1',
        'other-conversation-2',
        'other-conversation-3',
        'other-conversation-4',
        'other-conversation-5',
        'other-conversation-6',
      ])
      expect((await run(store.getProject(project.id, { limit: 1 }))).otherCheckouts).toHaveLength(1)
      expect((await run(store.readTaskDetail(task.id, { limit: 1 }))).conversations).toHaveLength(1)
      expect(await run(store.readTaskSnapshot(task.id, 10))).toEqual(before)
    } finally {
      await writer.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('fails closed on corrupt read metadata and pending request state without exposing stored content', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-corrupt-reads-'))
    const filename = join(directory, 'workspace.sqlite')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const secret = 'corrupt-private-content'
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_project SET payload = ${JSON.stringify({ secret })}`
        }),
      )
      const projectReads: ReadonlyArray<Effect.Effect<unknown, WorkspaceStoreError>> = [
        store.listProjects(),
        store.getProject(project.id),
        store.listTasks(project.id),
      ]
      for (const read of projectReads) {
        const error = await run(Effect.flip(read))
        expect(error).toMatchObject({ code: 'invalid-data' })
        expect(JSON.stringify(error)).not.toContain(secret)
      }
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_project SET payload = ${JSON.stringify(project)}`
          yield* sql`UPDATE workspace_conversation SET payload = '{'`
        }),
      )
      for (const read of [
        store.readTaskDetail(task.id),
        store.readConversationPage(conversation.id, 0, 10),
      ] as ReadonlyArray<Effect.Effect<unknown, WorkspaceStoreError>>) {
        await expect(run(read)).rejects.toMatchObject({ code: 'invalid-data' })
      }
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_conversation SET payload = ${JSON.stringify({ ...conversation, taskId: task.id })}`
          yield* sql`UPDATE workspace_checkout SET payload = '{'`
        }),
      )
      await expect(run(store.getProject(project.id))).rejects.toMatchObject({ code: 'invalid-data' })
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_checkout SET payload = ${JSON.stringify({ ...checkout, projectId: project.id })}`
        }),
      )
      await acceptRun(store, run)
      await run(
        store.recordDriverEvent(command.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'pending',
          occurredAt: command.issuedAt,
          event: {
            kind: 'requestPending',
            request: {
              runId: command.runId,
              requestId: 'pending',
              generation: 1,
              kind: 'question',
              prompt: 'Question',
              questions: [],
            },
          },
        }),
      )
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_execution_event SET payload = '{' WHERE kind = 'driverEvent'`
          yield* sql`UPDATE workspace_agent_session SET status = 'corrupt'`
        }),
      )
      await expect(run(store.listPendingRuntimeRequests(task.id, 0, 10))).rejects.toMatchObject({
        code: 'invalid-data',
      })
      await expect(run(store.listNativeAgentSessions(task.id))).rejects.toMatchObject({ code: 'invalid-data' })
    } finally {
      await writer.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('uses the global snapshot watermark even when a Conversation has no events', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(
        store.createTask({
          task: { ...task, id: 'other-task' as never },
          conversation: { ...conversation, id: 'other-conversation' as never },
        }),
      )
      await acceptRun(store, run, {
        ...command,
        taskId: 'other-task' as never,
        conversationId: 'other-conversation' as never,
      })
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.highWatermark).toBe(3)
      await expect(run(store.readConversationPage(conversation.id, 0, 500, snapshot.highWatermark))).resolves.toEqual({
        items: [],
        highWatermark: 3,
        nextAfterSequence: null,
        hasMore: false,
      })
      await expect(run(store.readConversationPage(conversation.id, 0, 500, 4))).rejects.toMatchObject({
        code: 'invalid-data',
      })
    })
  })

  it('returns not-found for dispatch failure and interruption of unknown runs', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await expect(
        run(
          store.failDispatch('missing-run' as never, {
            ownerEpoch: 7,
            occurredAt: '2026-10-29T10:00:02Z',
            outcome: 'failed',
            reason: 'launch-failed',
          }),
        ),
      ).rejects.toMatchObject({ code: 'not-found' })
      await expect(
        run(store.requestInterrupt('missing-run' as never, 7, '2026-10-29T10:00:02Z')),
      ).rejects.toMatchObject({
        code: 'not-found',
      })
    })
  })

  it('returns authoritative run contexts, prioritizes unresolved Runs, and reports bounded snapshot coverage', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.workspace-run-snapshot-'))
    const filename = join(directory, 'workspace.db')
    const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
    const writer = ManagedRuntime.make(Sqlite.SqliteClient.layer({ filename }))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)

      const extraCheckout = (id: string, path: string) => ({
        id: id as never,
        projectId: project.id,
        kind: 'worktree' as const,
        path,
        branch: id,
        createdAt: '2026-10-29T10:00:00Z',
      })
      const additionalContexts = [
        { conversationId: 'c-2', checkoutId: 'co-2' },
        { conversationId: 'c-3', checkoutId: 'co-3' },
      ]
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          for (const context of additionalContexts) {
            const checkoutRecord = extraCheckout(context.checkoutId, `C:/repo/${context.checkoutId}`)
            const conversationRecord = {
              id: context.conversationId,
              taskId: task.id,
              title: context.conversationId,
              createdAt: '2026-10-29T10:00:00Z',
            }
            yield* sql`INSERT INTO workspace_checkout (id, project_id, payload) VALUES (${checkoutRecord.id}, ${project.id}, ${JSON.stringify(checkoutRecord)})`
            yield* sql`INSERT INTO workspace_conversation (id, task_id, payload) VALUES (${context.conversationId}, ${task.id}, ${JSON.stringify(conversationRecord)})`
          }
        }),
      )

      const activeOne: BeginRunCommand = {
        ...command,
        commandId: 'snapshot-active-one',
        runId: 'snapshot-run-one' as never,
        issuedAt: '2026-10-29T10:00:01Z',
      }
      const activeTwo: BeginRunCommand = {
        ...command,
        commandId: 'snapshot-active-two',
        runId: 'snapshot-run-two' as never,
        issuedAt: '2026-10-29T10:00:02Z',
        conversationId: 'c-2' as never,
        checkoutId: 'co-2' as never,
        provisionalAgentSessionId: 'session-2',
        driverId: 'other-driver',
        connectionId: 'other-connection',
      }
      const terminal: BeginRunCommand = {
        ...command,
        commandId: 'snapshot-terminal',
        runId: 'snapshot-run-terminal' as never,
        issuedAt: '2026-10-29T10:00:03Z',
        conversationId: 'c-3' as never,
        checkoutId: 'co-3' as never,
        provisionalAgentSessionId: 'session-3',
      }
      await run(store.beginRun(activeOne))
      await run(store.beginRun(activeTwo))
      await run(store.beginRun(terminal))
      await run(
        store.failDispatch(terminal.runId, {
          ownerEpoch: 7,
          occurredAt: terminal.issuedAt,
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const rows = yield* sql`SELECT payload FROM workspace_agent_run WHERE id = ${terminal.runId}`
          const payload = JSON.parse(String(rows[0]?.payload)) as Record<string, unknown>
          yield* sql`UPDATE workspace_agent_run SET payload = ${JSON.stringify({ ...payload, failure: 'x'.repeat(20_000) })} WHERE id = ${terminal.runId}`
        }),
      )

      const limited = await run(store.readTaskSnapshot(task.id, 2))
      expect(limited.runs.map(run => run.id)).toEqual([activeTwo.runId, activeOne.runId])
      expect(limited.runContexts).toEqual([
        {
          runId: activeTwo.runId,
          conversationId: activeTwo.conversationId,
          checkoutId: activeTwo.checkoutId,
          driverId: activeTwo.driverId,
          connectionId: activeTwo.connectionId,
          workspacePath: 'C:/repo/co-2',
          accessMode: 'approval-required',
        },
        {
          runId: activeOne.runId,
          conversationId: activeOne.conversationId,
          checkoutId: activeOne.checkoutId,
          driverId: activeOne.driverId,
          connectionId: activeOne.connectionId,
          workspacePath: checkout.path,
          accessMode: 'approval-required',
        },
      ])
      expect(limited.runs.every(run => run.sessionId == null)).toBe(true)
      expect(limited.runCoverage).toEqual({ total: 3, returned: 2, truncated: true })

      const completeLimit = await run(store.readTaskSnapshot(task.id, 3))
      expect(completeLimit.runs.at(-1)).toMatchObject({
        id: terminal.runId,
        status: 'failed',
        failure: 'x'.repeat(1024),
      })
      expect(completeLimit.runCoverage).toEqual({ total: 3, returned: 3, truncated: true })
      expect(Buffer.byteLength(JSON.stringify(completeLimit.runs), 'utf8')).toBeLessThanOrEqual(1024 * 1024)
      expect(
        Buffer.byteLength(JSON.stringify({ runs: completeLimit.runs, runContexts: completeLimit.runContexts }), 'utf8'),
      ).toBeLessThanOrEqual(1024 * 1024)
      await writer.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`UPDATE workspace_dispatch_intent SET conversation_id = '' WHERE run_id = ${activeOne.runId}`
        }),
      )
      await expect(run(store.readTaskSnapshot(task.id, 3))).rejects.toMatchObject({ code: 'invalid-data' })
    } finally {
      await writer.dispose()
      await runtime.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('tails sparse Conversation history, pages backward without overlap, then resumes forward at the watermark', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      const otherTask = {
        ...task,
        id: 'task-other-conversation' as never,
        title: 'Other task',
      }
      const otherConversation = {
        ...conversation,
        id: 'conversation-other' as never,
        title: 'Other conversation',
      }
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))

      const dispatch = async (index: number, other: boolean) => {
        const minute = index * 2 + (other ? 1 : 0)
        const issuedAt = new Date(Date.UTC(2026, 9, 29, 10, minute)).toISOString()
        const intent: BeginRunCommand = {
          ...command,
          commandId: `tail-${other ? 'other' : 'target'}-${index}`,
          runId: `tail-run-${other ? 'other' : 'target'}-${index}` as never,
          provisionalAgentSessionId: `tail-session-${other ? 'other' : 'target'}-${index}`,
          taskId: other ? otherTask.id : task.id,
          conversationId: other ? otherConversation.id : conversation.id,
          issuedAt,
          prompt: `Prompt ${index}`,
        }
        await run(store.beginRun(intent))
        await run(
          store.failDispatch(intent.runId, {
            ownerEpoch: 7,
            occurredAt: issuedAt,
            outcome: 'failed',
            reason: 'launch-failed',
          }),
        )
      }
      for (let index = 0; index < 55; index += 1) {
        await dispatch(index, false)
        await dispatch(index, true)
      }

      const tail = await run(store.readConversationPage(conversation.id, 0, 17, undefined, { direction: 'backward' }))
      expect(tail.items).toHaveLength(17)
      expect(tail.items.at(-1)?.event.sequence).toBeLessThan(tail.highWatermark)
      expect(tail.items.at(-1)?.event.runId).toBe('tail-run-target-54')
      expect(tail.hasMore).toBe(true)
      expect(tail.nextBeforeSequence).toBe((tail.items[0]?.event.sequence ?? 0) - 1)

      const pages = [tail]
      let beforeSequence = tail.nextBeforeSequence
      while (pages.at(-1)?.hasMore) {
        if (beforeSequence == null) throw new Error('Expected a backward Conversation cursor')
        const page = await run(
          store.readConversationPage(conversation.id, 0, 17, tail.highWatermark, {
            direction: 'backward',
            beforeSequence,
          }),
        )
        expect(page.highWatermark).toBe(tail.highWatermark)
        pages.push(page)
        beforeSequence = page.nextBeforeSequence
      }
      const history = [...pages].reverse().flatMap(page => page.items)
      const sequences = history.map(item => item.event.sequence)
      expect(history).toHaveLength(110)
      expect(new Set(sequences).size).toBe(110)
      expect(sequences).toEqual([...sequences].sort((left, right) => left - right))
      const messages = history.flatMap(item => (item.userMessage ? [item.userMessage.id] : []))
      expect(messages).toHaveLength(55)
      expect(new Set(messages).size).toBe(55)

      const caughtUpBeforeNewWork = await run(store.readConversationPage(conversation.id, tail.highWatermark, 10))
      expect(caughtUpBeforeNewWork).toMatchObject({ items: [], hasMore: false, nextAfterSequence: null })
      await dispatch(55, false)
      const catchUp = await run(store.readConversationPage(conversation.id, tail.highWatermark, 10))
      expect(catchUp.items.map(item => item.event.kind)).toEqual(['runQueued', 'runFailed'])
      expect(catchUp.items[0]?.userMessage).toMatchObject({ content: 'Prompt 55' })
    })
  })
})

describe('side chat storage', () => {
  const sideTaskId = 'side-task:side-1' as never
  const sideConversation = { id: 'side-conversation:side-1' as never, createdAt: '2026-10-29T10:00:00Z' }
  const sideTask = {
    id: sideTaskId,
    projectId: project.id,
    title: 'Side chat',
    description: 'Side chat linked to a parent conversation.',
    createdAt: '2026-10-29T10:00:00Z',
  }
  const sideCommand = {
    ...command,
    commandId: 'side-cmd-1',
    runId: 'side-run-1' as never,
    taskId: sideTaskId,
    conversationId: sideConversation.id,
    provisionalAgentSessionId: 'side-session-1',
    prompt: 'Side question',
  }
  const bringBack = (id: string, sideChatId: string) => ({
    id,
    parentTaskId: task.id,
    parentConversationId: conversation.id,
    sideChatId,
    sideTaskId,
    sideConversationId: sideConversation.id,
    sourceRunId: 'side-run-1' as never,
    title: 'Side chat',
    digest: 'User: question\nAssistant: finding',
    truncated: false,
    status: 'pending' as const,
    createdAt: '2026-10-29T10:00:05.000Z',
    consumedRunId: null,
    consumedAt: null,
  })
  const createSideTask = async (store: WorkspaceStore['Service'], run: RunEffect) => {
    await run(
      store.createTask({
        task: {
          ...sideTask,
          sideChat: { parentTaskId: task.id, parentConversationId: conversation.id },
        },
        conversation: sideConversation,
      }),
    )
  }
  const sideChatEvents = async (store: WorkspaceStore['Service'], run: RunEffect) =>
    (await run(store.pageEvents(0, 500))).events.filter(event => event.kind === 'sideChatBringBack')

  it('hides side chat Tasks from Task listings while keeping them addressable', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      const listed = await run(store.listTasks(project.id, { includeArchived: true }))
      expect(listed.items.map(item => item.id)).toEqual([task.id])
      expect(listed.total).toBe(1)
      const snapshot = await run(store.readTaskSnapshot(sideTaskId, 10))
      expect(snapshot.task.sideChat).toBe(true)
      expect((await run(store.readTaskSnapshot(task.id, 10))).task.sideChat).toBe(false)
    })
  })

  it('keeps a bring-back refused while the parent Conversation has an active Run or queued follow-up', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      await run(store.beginRun(command))
      await expect(run(store.recordSideChatBringBack(bringBack('bb-busy', 'side-chat:side-1')))).resolves.toEqual({
        _tag: 'parent-busy',
      })
      await expect(run(store.readPendingSideChatBringBack(conversation.id))).resolves.toBeNull()
    })
  })

  it('supersedes a pending bring-back from the same side chat and refuses one from another', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      const first = await run(store.recordSideChatBringBack(bringBack('bb-1', 'side-chat:side-1')))
      expect(first).toMatchObject({ _tag: 'recorded', supersedesId: null })
      const second = await run(store.recordSideChatBringBack(bringBack('bb-2', 'side-chat:side-1')))
      expect(second).toMatchObject({ _tag: 'recorded', supersedesId: 'bb-1' })
      expect(await run(store.readPendingSideChatBringBack(conversation.id))).toMatchObject({ id: 'bb-2' })
      await expect(run(store.recordSideChatBringBack(bringBack('bb-3', 'side-chat:other')))).resolves.toEqual({
        _tag: 'bring-back-pending',
        pendingSideChatId: 'side-chat:side-1',
      })
    })
  })

  it('consumes a pending bring-back once for the next Run, and a retry returns the same record', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      await run(store.recordSideChatBringBack(bringBack('bb-consume', 'side-chat:side-1')))
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      const consumed = await run(
        store.consumeSideChatBringBack(command.runId, { ownerEpoch: 7, occurredAt: '2026-10-29T10:00:03Z' }),
      )
      expect(consumed).toMatchObject({ id: 'bb-consume', status: 'consumed', consumedRunId: command.runId })
      const retried = await run(
        store.consumeSideChatBringBack(command.runId, { ownerEpoch: 7, occurredAt: '2026-10-29T10:00:04Z' }),
      )
      expect(retried).toEqual(consumed)
      expect(await sideChatEvents(store, run)).toHaveLength(1)
      expect(await run(store.readPendingSideChatBringBack(conversation.id))).toBeNull()
    })
  })

  it('returns a consumed bring-back to pending when its Run fails before the driver starts', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      await run(store.recordSideChatBringBack(bringBack('bb-release', 'side-chat:side-1')))
      await run(store.beginRun(command))
      await run(store.claimDispatch(command.runId, 7, '2026-10-29T10:00:02Z'))
      await run(store.consumeSideChatBringBack(command.runId, { ownerEpoch: 7, occurredAt: '2026-10-29T10:00:03Z' }))
      await run(
        store.failDispatch(command.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:04Z',
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      expect(await run(store.readPendingSideChatBringBack(conversation.id))).toMatchObject({
        id: 'bb-release',
        status: 'pending',
        consumedRunId: null,
      })
      expect(await run(store.readOutboxDueAt())).toBe(0)
    })
  })

  it('deletes an unused side chat with its pending bring-back, but keeps one that already has Runs', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      await run(store.recordSideChatBringBack(bringBack('bb-delete', 'side-chat:side-1')))
      await run(
        store.createTask({
          task: {
            ...sideTask,
            id: 'side-task:used' as never,
            sideChat: { parentTaskId: task.id, parentConversationId: conversation.id },
          },
          conversation: { id: 'side-conversation:used' as never, createdAt: '2026-10-29T10:00:00Z' },
        }),
      )
      await run(
        store.beginRun({
          ...sideCommand,
          commandId: 'used-cmd',
          runId: 'used-run' as never,
          taskId: 'side-task:used' as never,
          conversationId: 'side-conversation:used' as never,
        }),
      )
      await expect(
        run(
          store.deleteSideChatTask({
            sideChatId: 'side-chat:used',
            sideTaskId: 'side-task:used' as never,
            onlyIfUnused: true,
          }),
        ),
      ).resolves.toBe(false)
      await expect(run(store.readTaskSnapshot('side-task:used' as never, 10))).resolves.toMatchObject({
        runs: [{ id: 'used-run' }],
      })
      await expect(
        run(store.deleteSideChatTask({ sideChatId: 'side-chat:side-1', sideTaskId, onlyIfUnused: true })),
      ).resolves.toBe(true)
      await expect(run(store.readTaskSnapshot(sideTaskId, 10))).rejects.toMatchObject({ code: 'not-found' })
      await expect(run(store.readPendingSideChatBringBack(conversation.id))).resolves.toBeNull()
    })
  })

  it('deletes a side chat whose first launch failed before the driver, since no agent work happened', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createSideTask(store, run)
      await run(store.beginRun(sideCommand))
      await run(
        store.failDispatch(sideCommand.runId, {
          ownerEpoch: 7,
          occurredAt: '2026-10-29T10:00:02Z',
          outcome: 'failed',
          reason: 'launch-failed',
        }),
      )
      await expect(run(store.readTaskSnapshot(sideTaskId, 10))).resolves.toMatchObject({
        runs: [{ id: 'side-run-1', status: 'failed' }],
      })
      await expect(
        run(store.deleteSideChatTask({ sideChatId: 'side-chat:side-1', sideTaskId, onlyIfUnused: true })),
      ).resolves.toBe(true)
      await expect(run(store.readTaskSnapshot(sideTaskId, 10))).rejects.toMatchObject({ code: 'not-found' })
    })
  })

  it('never deletes a Task that is not a side chat', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await run(store.deleteSideChatTask({ sideChatId: 'side-chat:none', sideTaskId: task.id, onlyIfUnused: false }))
      await expect(run(store.readTaskSnapshot(task.id, 10))).resolves.toMatchObject({ task: { id: task.id } })
    })
  })
})

describe('Coach chat storage', () => {
  const coach = { ...project, id: 'coach-project' as never, repositoryIdentity: 'repo:coach', isCoach: true }
  const coachCheckout = { ...checkout, id: 'coach-checkout' as never, path: 'C:/coach' }
  const coachTask = { ...task, id: 'coach-task' as never, projectId: coach.id, title: 'Private coaching' }
  const coachConversation = { ...conversation, id: 'coach-conversation' as never, title: coachTask.title }
  const creation = { commandId: 'create-coach', task: coachTask, conversation: coachConversation }
  const coachRun = {
    ...command,
    commandId: 'start-coach',
    runId: 'coach-run' as never,
    taskId: coachTask.id,
    conversationId: coachConversation.id,
    checkoutId: coachCheckout.id,
    attachments: [
      { id: 'a'.repeat(64), name: 'notes.txt', mediaType: 'text/plain', size: 10, source: 'reference' as const },
    ],
  }

  async function createCoachChat(store: WorkspaceStore['Service'], run: RunEffect): Promise<void> {
    await run(store.registerProject({ project: coach, mainCheckout: coachCheckout }))
    await run(store.createTask(creation))
  }

  it('requires a JSON boolean true for both discard and startup sweep', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-coach-marker-'))
    const filename = join(directory, 'workspace.sqlite')
    try {
      await withStore(async (store, run) => {
        await createCoachChat(store, run)
        await Effect.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`UPDATE workspace_project SET payload = json_set(payload, '$.isCoach', 1) WHERE id = ${coach.id}`
          }).pipe(Effect.provide(Sqlite.SqliteClient.layer({ filename }))),
        )
        await expect(run(store.listActiveCoachRuns(coachTask.id))).rejects.toMatchObject({
          code: 'membership-conflict',
        })
        await expect(run(store.purgeCoachChat(coachTask.id))).rejects.toMatchObject({ code: 'membership-conflict' })
        await run(store.sweepCoachChats())
        await expect(run(store.readTaskDetail(coachTask.id))).resolves.toMatchObject({ task: { id: coachTask.id } })
      }, filename)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each(['parent', 'side'] as const)('refuses a Coach bring-back with a regular %s Conversation', async end => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createCoachChat(store, run)
      const record = {
        id: 'cross-project-bring-back',
        parentTaskId: coachTask.id,
        parentConversationId: end === 'parent' ? conversation.id : coachConversation.id,
        sideChatId: 'side-chat:legacy',
        sideTaskId: coachTask.id,
        sideConversationId: end === 'side' ? conversation.id : coachConversation.id,
        sourceRunId: coachRun.runId,
        title: 'Legacy side chat',
        digest: 'Private digest',
        truncated: false,
        status: 'pending' as const,
        createdAt: command.issuedAt,
        consumedRunId: null,
        consumedAt: null,
      }
      await expect(run(store.recordSideChatBringBack(record))).resolves.toMatchObject({ _tag: 'recorded' })
      await expect(run(store.purgeCoachChat(coachTask.id))).rejects.toMatchObject({ code: 'membership-conflict' })
      await expect(run(store.sweepCoachChats())).rejects.toMatchObject({ code: 'membership-conflict' })
      await expect(run(store.readPendingSideChatBringBack(record.parentConversationId))).resolves.toEqual(record)
      await expect(run(store.readTaskDetail(coachTask.id))).resolves.toMatchObject({ task: { id: coachTask.id } })
      await expect(run(store.readTaskDetail(task.id))).resolves.toMatchObject({ task: { id: task.id } })
    })
  })

  it('preserves both chats when a regular Conversation has a handoff from a Coach Run', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createCoachChat(store, run)
      await acceptRun(store, run, coachRun)
      await run(
        store.recordDriverEvent(coachRun.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'coach-finished',
          occurredAt: command.issuedAt,
          event: { kind: 'turnCompleted' },
        }),
      )
      await run(store.beginRun({ ...command, provisionalAgentSessionId: 'regular-session' }))
      await run(store.claimDispatch(command.runId, 7, command.issuedAt))
      await run(
        store.recordConversationHandoff(command.runId, {
          ownerEpoch: 7,
          occurredAt: command.issuedAt,
          handoff: {
            sourceRunId: coachRun.runId,
            sourceConnectionId: coachRun.connectionId,
            targetConnectionId: command.connectionId,
            highWatermark: 0,
            truncated: false,
          },
        }),
      )
      const before = await run(store.pageEvents(0, 100))
      await expect(run(store.purgeCoachChat(coachTask.id))).rejects.toMatchObject({ code: 'membership-conflict' })
      await expect(run(store.sweepCoachChats())).rejects.toMatchObject({ code: 'membership-conflict' })
      await expect(run(store.pageEvents(0, 100))).resolves.toEqual(before)
    })
  })

  it.each(['isCoach', 'isDirector'] as const)(
    'keeps an %s Project addressable while excluding it from paginated lists and conversation search',
    async marker => {
      await withStore(async (store, run) => {
        await setup(store, run)
        await run(
          store.registerProject({
            project: { ...coach, isCoach: false, [marker]: true },
            mainCheckout: coachCheckout,
          }),
        )
        await run(store.createTask(creation))
        await expect(run(store.getProject(coach.id))).resolves.toMatchObject({ project: { [marker]: true } })
        await expect(run(store.listProjects({ limit: 1 }))).resolves.toMatchObject({
          total: 1,
          items: [{ id: project.id }],
          nextAfterId: null,
        })
        await expect(
          run(store.listTasks(coach.id, { includeArchived: true, includeDelegated: true })),
        ).resolves.toEqual({
          total: 0,
          items: [],
          nextAfterId: null,
        })
        const search = store.searchPromptConversations
        if (!search) throw new Error('Conversation search was not installed')
        expect(await run(search({ query: 'Private coaching' }))).toEqual([])
        expect(await run(search({ query: 'Conversation' }))).toMatchObject([{ conversationId: conversation.id }])
        await expect(run(store.readTaskDetail(coachTask.id))).resolves.toMatchObject({ task: { id: coachTask.id } })
        await expect(
          run(
            store.createTask({
              task: { ...coachTask, id: 'second-coach-task' as never },
              conversation: { ...coachConversation, id: 'second-coach-conversation' as never },
            }),
          ),
        ).rejects.toMatchObject({ code: 'admission-conflict' })
      })
    },
  )

  it('reports no Coach chat before one exists, then its Task and Conversation, and ignores regular chats', async () => {
    await withStore(async (store, run) => {
      await expect(run(store.getCoachChat())).resolves.toBeNull()
      await setup(store, run)
      await expect(run(store.getCoachChat())).resolves.toBeNull()
      await run(store.registerProject({ project: coach, mainCheckout: coachCheckout }))
      await expect(run(store.getCoachChat())).resolves.toBeNull()
      await run(store.createTask(creation))
      await expect(run(store.getCoachChat())).resolves.toEqual({
        taskId: coachTask.id,
        conversationId: coachConversation.id,
      })
      await run(store.purgeCoachChat(coachTask.id))
      await expect(run(store.getCoachChat())).resolves.toBeNull()
    })
  })

  it('excludes a side chat Task from the Coach chat identity', async () => {
    const directory = mkdtempSync(join(process.cwd(), 'watchtower-coach-side-'))
    const filename = join(directory, 'workspace.sqlite')
    try {
      await withStore(async (store, run) => {
        await createCoachChat(store, run)
        await Effect.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            yield* sql`UPDATE workspace_task SET side_chat = 1 WHERE id = ${coachTask.id}`
          }).pipe(Effect.provide(Sqlite.SqliteClient.layer({ filename }))),
        )
        await expect(run(store.getCoachChat())).resolves.toBeNull()
      }, filename)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('admits exactly one Coach Task, refuses side chats, and admits a new one after a discard', async () => {
    await withStore(async (store, run) => {
      await createCoachChat(store, run)
      const second = {
        task: { ...coachTask, id: 'second-coach-task' as never },
        conversation: { ...coachConversation, id: 'second-coach-conversation' as never },
      }
      await expect(run(store.createTask(second))).rejects.toMatchObject({ code: 'admission-conflict' })
      await expect(
        run(
          store.createTask({
            ...second,
            task: { ...second.task, sideChat: { parentTaskId: task.id, parentConversationId: conversation.id } },
          }),
        ),
      ).rejects.toMatchObject({
        code: 'membership-conflict',
      })
      await expect(run(store.getCoachChat())).resolves.toMatchObject({ taskId: coachTask.id })
      await run(store.purgeCoachChat(coachTask.id))
      await run(store.createTask(second))
      await expect(run(store.getCoachChat())).resolves.toEqual({
        taskId: second.task.id,
        conversationId: second.conversation.id,
      })
    })
  })

  it('refuses a regular Task and purges a settled Coach chat with its execution and receipts', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createCoachChat(store, run)
      await expect(run(store.purgeCoachChat(task.id))).rejects.toMatchObject({ code: 'membership-conflict' })
      await acceptRun(store, run, coachRun)
      await expect(run(store.listActiveCoachRuns(coachTask.id))).resolves.toEqual([coachRun.runId])
      await expect(run(store.purgeCoachChat(coachTask.id))).rejects.toMatchObject({ code: 'admission-conflict' })
      const followUp = {
        commandId: 'coach-follow-up',
        taskId: coachTask.id,
        conversationId: coachConversation.id,
        prompt: 'One more question',
        issuedAt: command.issuedAt,
      }
      await run(store.enqueueFollowUp(followUp))
      await run(
        store.recordDriverEvent(coachRun.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'coach-approval',
          occurredAt: command.issuedAt,
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'coach-request',
              runId: coachRun.runId,
              sessionId: 'session-1' as never,
              generation: 1,
              kind: 'approval',
              prompt: 'Approve?',
              questions: [],
            },
          },
        }),
      )
      await run(
        store.recordRequestResponse({
          commandId: 'coach-response',
          issuedAt: command.issuedAt,
          runId: coachRun.runId,
          ownerEpoch: 7,
          generation: 1,
          requestId: 'coach-request',
          decision: { kind: 'approve' },
        }),
      )
      await run(
        store.recordSteer({
          commandId: 'coach-steer',
          issuedAt: command.issuedAt,
          runId: coachRun.runId,
          ownerEpoch: 7,
          generation: 1,
          message: 'Focus',
        }),
      )
      await run(
        store.recordDriverEvent(coachRun.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'coach-interrupted',
          occurredAt: command.issuedAt,
          event: { kind: 'turnInterrupted' },
        }),
      )
      const { events, highWatermark } = await run(store.pageEvents(0, 100))
      const firstCoachEvent = events[0]
      if (!firstCoachEvent) throw new Error('Coach run produced no events')
      const reference = {
        kind: 'event' as const,
        id: String(firstCoachEvent.sequence),
        digest: legacyFingerprint(firstCoachEvent),
      }
      await expect(run(store.readWorkspacePayload(reference, 0, 10))).resolves.toMatchObject({ truncated: true })
      await run(store.purgeCoachChat(coachTask.id))
      await run(store.purgeCoachChat(coachTask.id))
      await expect(run(store.readTaskDetail(coachTask.id))).rejects.toMatchObject({ code: 'not-found' })
      await expect(run(store.readConversationPage(coachConversation.id, 0, 10))).rejects.toMatchObject({
        code: 'not-found',
      })
      await expect(run(store.readWorkspacePayload(reference, 0, 10))).rejects.toMatchObject({
        code: 'not-found',
      })
      await run(store.beginRun({ ...command, provisionalAgentSessionId: 'regular-session' }))
      const first = await run(store.pageEvents(0, 1))
      expect(first).toMatchObject({ highWatermark: highWatermark + 1, nextAfterSequence: 1, hasMore: true })
      const remaining = await run(store.pageEvents(1, 100))
      const replay = [...first.events, ...remaining.events]
      expect(replay.map(event => event.sequence)).toEqual([...events.map(event => event.sequence), highWatermark + 1])
      expect(replay.slice(0, -1)).toEqual(
        events.map(({ sequence }) => ({
          sequence,
          schemaVersion: 1,
          kind: 'driverEvent',
          runId: 'purged',
          taskId: 'purged',
          generation: 1,
          occurredAt: '1970-01-01T00:00:00Z',
          data: { purged: true },
        })),
      )
      expect(replay.at(-1)).toMatchObject({ taskId: task.id, kind: 'runQueued' })
      await expect(run(store.readTaskDetail(task.id))).resolves.toMatchObject({ task: { id: task.id } })
      await expect(run(store.createTask(creation))).resolves.toMatchObject({ replayed: false })
      await expect(run(store.enqueueFollowUp(followUp))).resolves.toMatchObject({ replayed: false })
      await acceptRun(store, run, coachRun)
    })
  })

  it('sweeps an abandoned active chat and keeps the Coach project and checkout', async () => {
    await withStore(async (store, run) => {
      await setup(store, run)
      await createCoachChat(store, run)
      await acceptRun(store, run, coachRun)
      await run(store.recoverWorker(7, command.issuedAt))
      await expect(run(store.listActiveCoachRuns(coachTask.id))).resolves.toEqual([])
      await expect(run(store.purgeCoachChat(coachTask.id))).rejects.toMatchObject({ code: 'admission-conflict' })
      await run(store.sweepCoachChats())
      await run(store.sweepCoachChats())
      await expect(run(store.readTaskDetail(coachTask.id))).rejects.toMatchObject({ code: 'not-found' })
      await expect(run(store.readTaskDetail(task.id))).resolves.toMatchObject({ task: { id: task.id } })
      await expect(run(store.getProject(coach.id))).resolves.toMatchObject({ mainCheckout: { id: coachCheckout.id } })
      await expect(run(store.createTask(creation))).resolves.toMatchObject({ replayed: false })
    })
  })
})
