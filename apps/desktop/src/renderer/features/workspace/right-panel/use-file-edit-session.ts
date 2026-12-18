import { RegistryContext, useAtomMount, useAtomValue } from '@effect/atom-react'
import type { CheckoutScope, FileContent, WriteFileRequest } from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Schema from 'effect/Schema'
import { useCallback, useContext, useEffect, useMemo } from 'react'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

import { runWorkspaceOperation } from '../workspace-operation.js'
import { checkoutFileKey, lastCheckoutFileReadAtom, parseCheckoutFileKey } from './checkout-file-atoms.js'
import { refreshCheckout } from './checkout-refresh-atoms.js'
import { FileEditSession, type FileEditState } from './file-edit-session.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)
const writeFileAtom = () =>
  runtime.fn<WriteFileRequest>()(request =>
    Effect.flatMap(ApplicationClient, client => client('checkout:writeFile', request)),
  )
const EMPTY: FileEditState = { content: '', savedContent: '', saving: false, error: null }
const snapshots = Atom.family((key: string) =>
  Atom.keepAlive(Atom.make<FileEditState>({ ...EMPTY, ...readDraft(key) })),
)
const sessions = new WeakMap<AtomRegistry.AtomRegistry, Map<string, FileEditSession>>()
const retainedDraftSchema = Schema.Struct({ content: Schema.String, savedContent: Schema.String })
const isRetainedDraft = Schema.is(retainedDraftSchema)

function storageKey(key: string): string {
  return `watchtower.workspace.file-draft.v1:${key}`
}

function readDraft(key: string): Partial<FileEditState> {
  try {
    const draft: unknown = JSON.parse(localStorage.getItem(storageKey(key)) ?? 'null')
    if (isRetainedDraft(draft)) {
      return { content: draft.content, savedContent: draft.savedContent }
    }
  } catch {
    /* The in-memory draft remains available when storage cannot be read. */
  }
  return {}
}

function retainDraft(key: string, state: FileEditState): void {
  try {
    if (state.content === state.savedContent) localStorage.removeItem(storageKey(key))
    else
      localStorage.setItem(
        storageKey(key),
        JSON.stringify({ content: state.content, savedContent: state.savedContent }),
      )
  } catch {
    /* Saving to disk still works when draft storage is full. */
  }
}

function registrySessions(registry: AtomRegistry.AtomRegistry): Map<string, FileEditSession> {
  let owned = sessions.get(registry)
  if (!owned) {
    owned = new Map()
    sessions.set(registry, owned)
  }
  return owned
}

interface SessionSource {
  readonly key: string
  readonly atom: Atom.Writable<FileEditState>
  readonly registry: AtomRegistry.AtomRegistry
  readonly scope: CheckoutScope
  readonly path: string
  readonly remote: string
  readonly revision: FileContent['revision'] | undefined
  readonly persist: (request: WriteFileRequest) => Promise<{ readonly revision?: string | undefined }>
}

/** Opens the edit session for one file, seeded from the retained draft, and mirrors it into its atom and storage. */
function openFileEditSession(source: SessionSource, draft: Partial<FileEditState>): FileEditSession {
  const { key, atom, registry, scope, path, remote, revision, persist } = source
  let latestDraft: FileEditState | null = null
  let retainTimer: ReturnType<typeof setTimeout> | undefined
  return new FileEditSession({
    content: draft.savedContent ?? remote,
    revision: draft.savedContent === undefined || draft.savedContent === remote ? revision : undefined,
    persist: async (content, expectedContent) => {
      const result = await persist({
        projectId: scope.projectId,
        ...(scope.checkoutId ? { checkoutId: scope.checkoutId } : {}),
        path,
        content,
        expectedContent,
        includeIgnored: true,
      })
      return result.revision
    },
    changed: next => {
      registry.set(atom, next)
      latestDraft = next
      if (next.content === next.savedContent) {
        clearTimeout(retainTimer)
        retainTimer = undefined
        retainDraft(key, next)
      } else if (retainTimer === undefined) {
        retainTimer = setTimeout(() => {
          retainTimer = undefined
          if (latestDraft) retainDraft(key, latestDraft)
        }, 150)
      }
    },
    confirmed: () => refreshCheckout(registry, scope),
  })
}

/** Pushes one disk read into the file's shared session, opening the session, seeded from its draft, on the first. */
function receiveFileRead(registry: AtomRegistry.AtomRegistry, key: string, remote: string, file: FileContent): void {
  const ownedSessions = registrySessions(registry)
  const atom = snapshots(key)
  const session = ownedSessions.get(key)
  if (session) {
    session.receive(remote, file.revision)
    registry.set(atom, session.snapshot)
    return
  }
  const draft = readDraft(key)
  const { scope, path } = parseCheckoutFileKey(key)
  const opened = openFileEditSession(
    {
      key,
      atom,
      registry,
      scope,
      path,
      remote,
      revision: file.revision,
      persist: request => runWorkspaceOperation(registry, writeFileAtom, request),
    },
    draft,
  )
  ownedSessions.set(key, opened)
  if (draft.content !== undefined) {
    opened.change(draft.content)
    opened.receive(remote, file.revision)
  } else registry.set(atom, opened.snapshot)
}

/** While mounted, every settled text read of the file reaches its shared session. */
const fileReadReceiverAtom = Atom.family((key: string) =>
  Atom.readable(get => {
    const read = get(lastCheckoutFileReadAtom(key))
    if (read === null || Exit.isFailure(read)) return null
    const file = read.value
    if (!file.binary && !file.truncated && file.content !== null) receiveFileRead(get.registry, key, file.content, file)
    return null
  }),
)
const noFileReadReceiverAtom = Atom.make(null)

export function useFlushFileEdits(): (scope: CheckoutScope, path: string) => Promise<boolean> {
  const registry = useContext(RegistryContext)
  return useCallback(
    (scope: CheckoutScope, path: string) => {
      return sessions.get(registry)?.get(checkoutFileKey(scope, path))?.flush() ?? Promise.resolve(true)
    },
    [registry],
  )
}

export function useFileEditSession(scope: CheckoutScope, path: string | null, file: FileContent | null) {
  const registry = useContext(RegistryContext)
  const ownedSessions = registrySessions(registry)
  const flushFileEdits = useFlushFileEdits()
  const key = checkoutFileKey(scope, path ?? '')
  const atom = useMemo(() => snapshots(key), [key])
  const state = useAtomValue(atom)
  const remote = file?.content ?? null
  const writable = path !== null && file !== null && !file.binary && !file.truncated && remote !== null

  // The shared FileEditSession lives outside React; while the file is writable it receives each disk read.
  useAtomMount(writable ? fileReadReceiverAtom(key) : noFileReadReceiverAtom)

  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent): void {
      const current = ownedSessions.get(key)?.snapshot
      if (!current || current.content === current.savedContent) return
      retainDraft(key, current)
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [key, ownedSessions])

  return {
    content: ownedSessions.has(key) ? state.content : (remote ?? ''),
    dirty: state.content !== state.savedContent,
    saving: state.saving,
    error: state.error,
    writable,
    change: (content: string) => ownedSessions.get(key)?.change(content),
    save: () => flushFileEdits(scope, path ?? ''),
    reload: () => {
      if (remote !== null) ownedSessions.get(key)?.reload(remote, file?.revision)
    },
  }
}
