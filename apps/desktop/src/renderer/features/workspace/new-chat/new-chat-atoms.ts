import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

import {
  dispatchWorkspaceDraftsAtom,
  updateWorkspaceComposerPreferenceAtom,
  workspaceDraftsAtom,
} from '../drafts/draft-atoms.js'
import { workspaceQueryKey, type WorkspaceRequest } from '../lib.js'
import type { NewChatDraftEvent } from './new-chat-machine.js'
import { dispatchNewChatDraft, type NewChatDraftStorage, readNewChatDraft } from './new-chat-state.js'

const queryOptions = (selectionId: string) => ({ serializationKey: selectionId })
export const newChatProjectsSlot = createRpcQuerySlot({
  key: workspaceQueryKey,
  query: (request: WorkspaceRequest<'workspace:listProjects'>, selectionId: string) =>
    ApplicationClient.query('workspace:listProjects', request, queryOptions(selectionId)),
})
export const newChatProjectSlot = createRpcQuerySlot({
  key: workspaceQueryKey,
  query: (request: WorkspaceRequest<'workspace:getProject'>, selectionId: string) =>
    ApplicationClient.query('workspace:getProject', request, queryOptions(selectionId)),
})

const scratchRuntime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)
export const ensureScratchProjectAtom = scratchRuntime.fn<undefined>()(() =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:ensureScratchProject', {})
  }),
)

export const ensureCoachProjectAtom = scratchRuntime.fn<undefined>()(() =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:ensureCoachProject', {})
  }),
)

export const coachNewChatDraftAtom = Atom.keepAlive(Atom.make(''))
export const clearCoachNewChatDraftIfUnchangedAtom = Atom.writable(
  get => get(coachNewChatDraftAtom),
  (context, expectedText: string) => {
    if (context.get(coachNewChatDraftAtom) === expectedText) context.set(coachNewChatDraftAtom, '')
  },
)

export const newChatDraftAtom = Atom.keepAlive(Atom.make(''))
const newChatDraftStorageAtom = Atom.keepAlive(Atom.make<NewChatDraftStorage | null>(null))
const hydratedRegistries = new WeakSet<AtomRegistry.AtomRegistry>()

export function hydrateNewChatDraft(registry: AtomRegistry.AtomRegistry, storage: NewChatDraftStorage | null): void {
  if (hydratedRegistries.has(registry)) return
  hydratedRegistries.add(registry)
  registry.set(newChatDraftStorageAtom, storage)
  registry.set(newChatDraftAtom, readNewChatDraft(storage))
}

export const dispatchNewChatDraftAtom = Atom.writable(
  get => get(newChatDraftAtom),
  (context, event: NewChatDraftEvent) =>
    context.set(
      newChatDraftAtom,
      dispatchNewChatDraft(context.get(newChatDraftStorageAtom), context.get(newChatDraftAtom), event),
    ),
)

export const updateNewChatDraftAtom = Atom.writable(
  get => get(newChatDraftAtom),
  (context, text: string) => context.set(dispatchNewChatDraftAtom, { type: 'edit', text, now: Date.now() }),
)

export const appendNewChatDraftAtom = Atom.writable(
  get => get(newChatDraftAtom),
  (context, addition: string) => {
    const draft = context.get(newChatDraftAtom)
    if (draft.endsWith(addition)) return
    context.set(updateNewChatDraftAtom, draft ? `${draft}\n\n${addition}` : addition)
  },
)

export const clearConversationDraftIfUnchangedAtom = Atom.writable(
  get => get(workspaceDraftsAtom),
  (context, input: { readonly conversationId: ConversationId; readonly expectedText: string }) => {
    context.set(dispatchWorkspaceDraftsAtom, { type: 'clear-if-unchanged', ...input, now: Date.now() })
  },
)

export const clearNewChatDraftIfUnchangedAtom = Atom.writable(
  get => get(newChatDraftAtom),
  (context, expectedText: string) =>
    context.set(dispatchNewChatDraftAtom, { type: 'clear-if-unchanged', expectedText, now: Date.now() }),
)

export const saveConversationComposerPreferenceAtom = Atom.writable(
  get => get(workspaceDraftsAtom),
  (
    context,
    input: {
      readonly conversationId: ConversationId
      readonly checkoutId: string | null
      readonly connectionId: string
      readonly modelId?: string
      readonly modeId?: string
      readonly accessMode?: AgentAccessMode
      readonly configValues?: Readonly<Record<string, string>>
    },
  ) => {
    context.set(updateWorkspaceComposerPreferenceAtom, {
      conversationId: input.conversationId,
      preference: {
        ...(input.checkoutId ? { checkoutId: input.checkoutId } : {}),
        connectionId: input.connectionId,
        modelId: input.modelId ?? '',
        modeId: input.modeId ?? '',
        ...(input.accessMode ? { accessMode: input.accessMode } : {}),
        ...(input.configValues ? { configValues: input.configValues } : {}),
      },
    })
  },
)
