import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  createTaskCommandSchema,
  registerProjectCommandSchema,
  setTaskArchivedCommandSchema,
} from '@watchtower/shared/schemas/workspace-store'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Schema from 'effect/Schema'
import { expect, it } from 'vitest'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const project = Schema.decodeUnknownSync(registerProjectCommandSchema)
const chat = Schema.decodeUnknownSync(createTaskCommandSchema)
const archive = Schema.decodeUnknownSync(setTaskArchivedCommandSchema)
const at = (minute: number) => new Date(Date.parse('2026-11-20T00:00:00Z') + minute * 60_000).toISOString()

it('searches the chats of every Project by title or Project name, newest first', async () => {
  const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
  try {
    const store = await runtime.runPromise(WorkspaceStore)
    for (const [id, flags] of [
      ['Alpha', {}],
      ['Beta', {}],
      ['Scratch', { isScratch: true }],
    ] as const)
      await runtime.runPromise(
        store.registerProject(
          project({
            project: { id, name: id, repositoryIdentity: `repo:${id}`, createdAt: at(0), updatedAt: at(0), ...flags },
            mainCheckout: { id: `${id}-checkout`, kind: 'main', path: `C:/${id}`, createdAt: at(0) },
          }),
        ),
      )
    const create = (id: string, projectId: string, title: string, minute: number, extra: object = {}) =>
      runtime.runPromise(
        store.createTask(
          chat({
            task: { id, projectId, title, description: '', createdAt: at(minute), ...extra },
            conversation: { id: `${id}-conversation`, createdAt: at(minute) },
          }),
        ),
      )
    for (let index = 0; index < 40; index += 1) await create(`old-${index}`, 'Alpha', `Filler ${index}`, index)
    await create('export', 'Alpha', 'Fix the export button', 1)
    await create('palette', 'Beta', 'Build the palette', 100)
    await create('loose', 'Scratch', 'A quick question', 101)
    await create('gone', 'Beta', 'Archived palette', 102)
    await create('side', 'Beta', 'Side palette', 103, {
      sideChat: { parentTaskId: 'palette', parentConversationId: 'palette-conversation' },
    })
    await runtime.runPromise(
      store.setTaskArchived(archive({ commandId: 'archive', taskId: 'gone', archived: true, updatedAt: at(104) })),
    )
    const search = async (query: string) => runtime.runPromise(store.searchChats({ query }))

    const recent = await search('')
    expect(recent).toHaveLength(12)
    expect(recent.slice(0, 2)).toEqual([
      { taskId: 'loose', projectId: 'Scratch', projectName: null, title: 'A quick question', activityAt: at(101) },
      { taskId: 'palette', projectId: 'Beta', projectName: 'Beta', title: 'Build the palette', activityAt: at(100) },
    ])
    expect((await search('button export')).map(item => item.taskId)).toEqual(['export'])
    expect((await search('palette')).map(item => item.taskId)).toEqual(['palette'])
    expect((await search('no project')).map(item => item.taskId)).toEqual(['loose'])
    expect((await search('beta')).map(item => item.taskId)).toEqual(['palette'])
  } finally {
    await runtime.dispose()
  }
})

it('leaves out a damaged chat instead of failing the search', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-chat-search-'))
  const filename = join(directory, 'workspace.db')
  const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
  try {
    const store = await runtime.runPromise(WorkspaceStore)
    await runtime.runPromise(
      store.registerProject(
        project({
          project: { id: 'P', name: 'P', repositoryIdentity: 'repo:P', createdAt: at(0), updatedAt: at(0) },
          mainCheckout: { id: 'checkout', kind: 'main', path: 'C:/P', createdAt: at(0) },
        }),
      ),
    )
    for (const id of ['whole', 'malformed', 'untitled'])
      await runtime.runPromise(
        store.createTask(
          chat({
            task: { id, projectId: 'P', title: id, description: '', createdAt: at(1) },
            conversation: { id: `${id}-conversation`, createdAt: at(1) },
          }),
        ),
      )
    const database = new DatabaseSync(filename)
    const damage = database.prepare('UPDATE workspace_task SET payload = ? WHERE id = ?')
    damage.run('{', 'malformed')
    damage.run('{}', 'untitled')
    database.close()

    expect((await runtime.runPromise(store.searchChats({ query: '' }))).map(item => item.taskId)).toEqual(['whole'])
  } finally {
    await runtime.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})
