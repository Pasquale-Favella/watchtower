import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { Effect } from 'effect'
import { afterAll } from 'vitest'

import { openDatabase } from '../src/infrastructure/ingestion/sqlite.js'
import {
  createSqliteSessionParser,
  discoverSqliteSessionsEffect,
  OPENCODE_FAMILY_1X,
  OPENCODE_FAMILY_2X,
  type SqliteProviderConfig,
} from '../src/infrastructure/provider-adapters/opencode-family-sqlite.js'
import type { ParsedProviderCall } from '../src/infrastructure/provider-adapters/types.js'
import { providerParserIterator } from './fixtures/provider-effects.js'
import { describe, expect, it } from './support/effect.js'

// OpenCode 2.x migration `20261029002625_session_part` moved assistant content
// out of `session_message.data`: the projector writes `content: []` on the
// message row and one `session_part` row per part, keyed by
// (`message_id`, `ordinal`). A message an older build wrote inline content to
// after its parts were split reads as the part rows FOLLOWED BY that inline
// content, and a message that was never split keeps its inline content.

const DIR = 'C:\\work\\watchtower'
const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function fixtureDb(prefix: string): { dbDir: string; dbPath: string; db: DatabaseSync } {
  const dbDir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dbDir)
  const dbPath = join(dbDir, 'opencode-test.db')
  return { dbDir, dbPath, db: new DatabaseSync(dbPath) }
}

const CONFIG = (dbDir: string): SqliteProviderConfig => ({
  providerName: 'opencode',
  displayName: 'OpenCode',
  dbDir,
  dbFilePrefix: 'opencode',
  generations: [OPENCODE_FAMILY_2X, OPENCODE_FAMILY_1X],
})

/// The 2.x tables plus `session_part`, column for column as the migration
/// writes it (constraints dropped: the reader never relies on them).
function createSessionPartSchema(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE session_v2 (id TEXT, directory TEXT, title TEXT, time_created REAL, time_archived REAL, parent_id TEXT)',
  )
  db.exec(
    'CREATE TABLE session_message (session_id TEXT, id TEXT, type TEXT, seq INTEGER, time_created REAL, data BLOB)',
  )
  db.exec(
    'CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, ' +
      'type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, ' +
      'PRIMARY KEY (message_id, ordinal))',
  )
}

function insertSession(db: DatabaseSync, id: string, parentId: string | null = null): void {
  db.prepare('INSERT INTO session_v2 (id, directory, title, time_created, parent_id) VALUES (?, ?, ?, ?, ?)').run(
    id,
    DIR,
    `title-${id}`,
    1750000000,
    parentId,
  )
}

function insertMessage(
  db: DatabaseSync,
  row: { sessionId: string; id: string; type: string; seq: number; timeCreated: number; data: unknown },
): void {
  db.prepare(
    'INSERT INTO session_message (session_id, id, type, seq, time_created, data) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(row.sessionId, row.id, row.type, row.seq, row.timeCreated, JSON.stringify(row.data))
}

function insertPart(
  db: DatabaseSync,
  row: { sessionId: string; messageId: string; ordinal: number; type: string; data: unknown; callId?: string },
): void {
  db.prepare(
    'INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    row.messageId,
    row.sessionId,
    row.ordinal,
    row.type,
    row.callId ?? null,
    1750000000000,
    1750000000000,
    typeof row.data === 'string' ? row.data : JSON.stringify(row.data),
  )
}

const ASSISTANT_ENVELOPE = {
  model: { id: 'gpt-5', providerID: 'openai' },
  cost: 0,
  tokens: { input: 1200, output: 340, reasoning: 90, cache: { read: 8000, write: 15 } },
  content: [],
}

async function parseSession(dbDir: string, dbPath: string, sessionId: string): Promise<ParsedProviderCall[]> {
  const calls: ParsedProviderCall[] = []
  const parser = createSqliteSessionParser(
    { path: `${dbPath}:${sessionId}`, project: 'p', provider: 'opencode' },
    new Set(),
    CONFIG(dbDir),
  )
  for await (const call of providerParserIterator(parser)) calls.push(call)
  return calls
}

function normalize(dbPath: string, sessionId: string): ReturnType<typeof OPENCODE_FAMILY_2X.normalizeMessages> {
  const db = openDatabase(dbPath)
  try {
    return OPENCODE_FAMILY_2X.normalizeMessages(db, sessionId)
  } finally {
    db.close()
  }
}

describe('OpenCode 2.x session_part', () => {
  it.effect('reads assistant content from session_part when the message row holds content: []', () =>
    Effect.gen(function* () {
      const { dbDir, dbPath, db } = fixtureDb('oc-part-e2e-')
      createSessionPartSchema(db)
      insertSession(db, 'ses-1')
      insertMessage(db, {
        sessionId: 'ses-1',
        id: 'msg-user',
        type: 'user',
        seq: 0,
        timeCreated: 1750000000000,
        data: { text: 'please run the tests' },
      })
      insertMessage(db, {
        sessionId: 'ses-1',
        id: 'msg-a',
        type: 'assistant',
        seq: 1,
        timeCreated: 1750000001000,
        data: ASSISTANT_ENVELOPE,
      })
      insertPart(db, {
        sessionId: 'ses-1',
        messageId: 'msg-a',
        ordinal: 0,
        type: 'text',
        data: { type: 'text', text: 'running' },
      })
      insertPart(db, {
        sessionId: 'ses-1',
        messageId: 'msg-a',
        ordinal: 1,
        type: 'tool',
        callId: 'call-1',
        data: {
          type: 'tool',
          id: 'call-1',
          name: 'bash',
          state: { status: 'completed', input: { command: 'npm test' } },
        },
      })
      db.close()

      const sources = yield* discoverSqliteSessionsEffect(CONFIG(dbDir))
      expect(sources.map(s => s.path)).toEqual([`${dbPath}:ses-1`])

      const calls = yield* Effect.promise(() => parseSession(dbDir, dbPath, 'ses-1'))
      expect(calls).toEqual([
        expect.objectContaining({
          deduplicationKey: 'opencode:ses-1:msg-a',
          inputTokens: 1200,
          model: 'openai/gpt-5',
          tools: ['Bash'],
          bashCommands: ['npm'],
          userMessage: 'please run the tests',
          workingDirectory: DIR,
        }),
      ])
    }),
  )

  it('orders parts by ordinal within each message, whatever the insertion order', () => {
    const { dbPath, db } = fixtureDb('oc-part-order-')
    createSessionPartSchema(db)
    insertSession(db, 'ses-1')
    insertMessage(db, {
      sessionId: 'ses-1',
      id: 'msg-a',
      type: 'assistant',
      seq: 0,
      timeCreated: 1,
      data: ASSISTANT_ENVELOPE,
    })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-a',
      ordinal: 2,
      type: 'tool',
      data: { type: 'tool', name: 'read' },
    })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-a',
      ordinal: 0,
      type: 'reasoning',
      data: { type: 'reasoning', text: 'thinking' },
    })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-a',
      ordinal: 1,
      type: 'text',
      data: { type: 'text', text: 'answer' },
    })
    db.close()

    const normalized = normalize(dbPath, 'ses-1')
    expect(normalized.partsByMsg.get('msg-a')).toEqual([
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: 'answer' },
      { type: 'tool', tool: 'read', state: { input: {} } },
    ])
    expect(normalized.partRowCount).toBe(3)
  })

  it('reads part rows followed by inline content when one message holds both', () => {
    const { dbPath, db } = fixtureDb('oc-part-both-')
    createSessionPartSchema(db)
    insertSession(db, 'ses-1')
    insertMessage(db, {
      sessionId: 'ses-1',
      id: 'msg-a',
      type: 'assistant',
      seq: 0,
      timeCreated: 1,
      data: { ...ASSISTANT_ENVELOPE, content: [{ type: 'tool', name: 'write', state: { input: { path: 'a.ts' } } }] },
    })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-a',
      ordinal: 0,
      type: 'tool',
      data: { type: 'tool', name: 'bash', state: { input: { command: 'ls' } } },
    })
    db.close()

    expect(normalize(dbPath, 'ses-1').partsByMsg.get('msg-a')).toEqual([
      { type: 'tool', tool: 'bash', state: { input: { command: 'ls' } } },
      { type: 'tool', tool: 'write', state: { input: { path: 'a.ts' } } },
    ])
  })

  it('keeps inline content for a message that was never split into part rows', () => {
    const { dbPath, db } = fixtureDb('oc-part-inline-')
    createSessionPartSchema(db)
    insertSession(db, 'ses-1')
    insertMessage(db, {
      sessionId: 'ses-1',
      id: 'msg-old',
      type: 'assistant',
      seq: 0,
      timeCreated: 1,
      data: { ...ASSISTANT_ENVELOPE, content: [{ type: 'text', text: 'inline' }] },
    })
    insertMessage(db, {
      sessionId: 'ses-1',
      id: 'msg-new',
      type: 'assistant',
      seq: 1,
      timeCreated: 2,
      data: ASSISTANT_ENVELOPE,
    })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-new',
      ordinal: 0,
      type: 'text',
      data: { type: 'text', text: 'split' },
    })
    db.close()

    const { partsByMsg } = normalize(dbPath, 'ses-1')
    expect(partsByMsg.get('msg-old')).toEqual([{ type: 'text', text: 'inline' }])
    expect(partsByMsg.get('msg-new')).toEqual([{ type: 'text', text: 'split' }])
  })

  it('takes the part type from the row when the data blob omits it, and skips unreadable part data', () => {
    const { dbPath, db } = fixtureDb('oc-part-type-')
    createSessionPartSchema(db)
    insertSession(db, 'ses-1')
    insertMessage(db, {
      sessionId: 'ses-1',
      id: 'msg-a',
      type: 'assistant',
      seq: 0,
      timeCreated: 1,
      data: ASSISTANT_ENVELOPE,
    })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-a',
      ordinal: 0,
      type: 'tool',
      data: { name: 'grep', state: { input: { pattern: 'x' } } },
    })
    insertPart(db, { sessionId: 'ses-1', messageId: 'msg-a', ordinal: 1, type: 'text', data: '{not json' })
    insertPart(db, { sessionId: 'ses-1', messageId: 'msg-a', ordinal: 2, type: 'text', data: '[1,2]' })
    db.close()

    expect(normalize(dbPath, 'ses-1').partsByMsg.get('msg-a')).toEqual([
      { type: 'tool', tool: 'grep', state: { input: { pattern: 'x' } } },
    ])
  })

  it('reads the part rows of child sessions in the walked tree', async () => {
    const { dbDir, dbPath, db } = fixtureDb('oc-part-tree-')
    createSessionPartSchema(db)
    insertSession(db, 'ses-parent')
    insertSession(db, 'ses-child', 'ses-parent')
    insertMessage(db, {
      sessionId: 'ses-child',
      id: 'msg-c',
      type: 'assistant',
      seq: 0,
      timeCreated: 1,
      data: ASSISTANT_ENVELOPE,
    })
    insertPart(db, {
      sessionId: 'ses-child',
      messageId: 'msg-c',
      ordinal: 0,
      type: 'tool',
      data: { type: 'tool', name: 'edit', state: { input: { filePath: 'x.ts' } } },
    })
    db.close()

    const calls = await parseSession(dbDir, dbPath, 'ses-parent')
    expect(calls.map(c => [c.deduplicationKey, c.tools])).toEqual([['opencode:ses-child:msg-c', ['Edit']]])
  })

  it('does not attach part rows to a non-assistant message', () => {
    const { dbPath, db } = fixtureDb('oc-part-user-')
    createSessionPartSchema(db)
    insertSession(db, 'ses-1')
    insertMessage(db, { sessionId: 'ses-1', id: 'msg-u', type: 'user', seq: 0, timeCreated: 1, data: { text: 'hi' } })
    insertPart(db, {
      sessionId: 'ses-1',
      messageId: 'msg-u',
      ordinal: 0,
      type: 'text',
      data: { type: 'text', text: 'stray' },
    })
    db.close()

    expect(normalize(dbPath, 'ses-1').partsByMsg.get('msg-u')).toEqual([{ type: 'text', text: 'hi' }])
  })

  it('still reads a 2.x DB that predates the session_part migration', () => {
    const { dbPath, db } = fixtureDb('oc-part-absent-')
    db.exec(
      'CREATE TABLE session_v2 (id TEXT, directory TEXT, title TEXT, time_created REAL, time_archived REAL, parent_id TEXT)',
    )
    db.exec(
      'CREATE TABLE session_message (session_id TEXT, id TEXT, type TEXT, seq INTEGER, time_created REAL, data BLOB)',
    )
    insertSession(db, 'ses-1')
    insertMessage(db, {
      sessionId: 'ses-1',
      id: 'msg-a',
      type: 'assistant',
      seq: 0,
      timeCreated: 1,
      data: { ...ASSISTANT_ENVELOPE, content: [{ type: 'text', text: 'inline' }] },
    })
    db.close()

    const normalized = normalize(dbPath, 'ses-1')
    expect(normalized.partsByMsg.get('msg-a')).toEqual([{ type: 'text', text: 'inline' }])
    expect(normalized.partRowCount).toBe(0)
    const probe = openDatabase(dbPath)
    try {
      expect(OPENCODE_FAMILY_2X.missingTables(probe)).toEqual([])
    } finally {
      probe.close()
    }
  })
})
