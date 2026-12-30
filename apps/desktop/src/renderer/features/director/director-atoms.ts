import type {
  DirectorLesson,
  DirectorLessonDraft,
  DirectorLessonScope,
  DirectorProposal,
  DirectorSettings,
} from '@watchtower/shared/schemas/director'
import type { DirectorSuggestion } from '@watchtower/shared/schemas/director-learning'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Atom from 'effect/reactivity/Atom'

import { registerScopedWorkspaceQueries } from '@/renderer/features/workspace/public.js'
import { applicationCommand } from '@/renderer/platform/atoms/application-command.js'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'
import { type SessionRequest, sessionRequestKey } from '@/renderer/platform/lib/query-keys.js'

export const overviewRequest = {}
export const directorOverviewSlot = createRpcQuerySlot({
  key: () => 'director-overview',
  query: (_: typeof overviewRequest, serializationKey) =>
    ApplicationClient.query('director:overview', {}, { serializationKey }),
})

export const directorActivitySlot = createRpcQuerySlot({
  key: ({ projectId }: { readonly projectId: ProjectId }) => `director-activity:${projectId}`,
  query: (request: { readonly projectId: ProjectId }, serializationKey) =>
    ApplicationClient.query('director:activity', request, { serializationKey }),
})

export const learningRequest = {}
export const directorLearningSlot = createRpcQuerySlot({
  key: () => 'director-learning',
  query: (_: typeof learningRequest, serializationKey) =>
    ApplicationClient.query('director:learning', {}, { serializationKey }),
})

export const chatRequest = {}
/** Opens the chat on its first read. Not polled: only New chat replaces it. */
export const directorChatSlot = createRpcQuerySlot({
  key: () => 'director-chat',
  query: (_: typeof chatRequest, serializationKey) =>
    ApplicationClient.query('director:openChat', { fresh: false }, { serializationKey }),
})

registerScopedWorkspaceQueries([directorOverviewSlot, directorActivitySlot, directorLearningSlot])

export type DirectorTab = 'chat' | 'review' | 'activity' | 'lessons'
export const directorTabAtom = Atom.keepAlive(Atom.make<DirectorTab>('chat'))
/** Review and Activity show the same project. Null shows all. */
export const directorProjectAtom = Atom.keepAlive(Atom.make<ProjectId | null>(null))

export interface ProposalReplyDraft {
  readonly reply: string
  readonly remember: 'no' | DirectorLessonScope['_tag']
  readonly lesson: string
}
/** What the user is writing outlives the card, which a filter or another tab removes. Null while not writing. */
export const proposalReplyAtom = Atom.family((_: DirectorProposal['id']) =>
  Atom.keepAlive(Atom.make<ProposalReplyDraft | null>(null)),
)

export const suggestionDraftAtom = Atom.family((_: DirectorSuggestion['id']) =>
  Atom.keepAlive(Atom.make<DirectorLessonDraft | null>(null)),
)

/** Shown instead of the stored settings until they catch up. */
export const pendingSettingsAtom = Atom.keepAlive(Atom.make<DirectorSettings | null>(null))
/** Resolves to false when the save failed. Null while nothing is being saved. */
export const savingSettingsAtom = Atom.keepAlive(Atom.make<Promise<boolean> | null>(null))

export const directorSpendSlot = createRpcQuerySlot({
  key: sessionRequestKey,
  query: (request: SessionRequest, serializationKey) =>
    ApplicationClient.query('store:session', request, { serializationKey, reactivityKeys: ['ledger', 'pricing'] }),
})

export interface DirectorApproval {
  readonly proposalId: DirectorProposal['id']
  /** Null starts the failed turn again. */
  readonly message: string | null
  readonly lesson?: DirectorLessonDraft | undefined
}
export interface DirectorLessonEdit extends DirectorLessonDraft {
  readonly id?: DirectorLesson['id'] | undefined
  readonly paused?: boolean | undefined
}

export interface DirectorSuggestionApproval {
  readonly id: DirectorSuggestion['id']
  readonly lesson: DirectorLessonDraft
  readonly replaces?: DirectorLesson['id'] | undefined
}

export const saveSettingsCommand = applicationCommand((rpc, settings: DirectorSettings) =>
  rpc('director:saveSettings', settings),
)
export const newChatCommand = applicationCommand(rpc => rpc('director:openChat', { fresh: true }))
export const checkCommand = applicationCommand(rpc => rpc('director:checkNow', {}))
export const approveCommand = applicationCommand((rpc, answer: DirectorApproval) => rpc('director:approve', answer))
export const dismissCommand = applicationCommand((rpc, answer: Pick<DirectorApproval, 'proposalId'>) =>
  rpc('director:dismiss', answer),
)
export const saveLessonCommand = applicationCommand((rpc, lesson: DirectorLessonEdit) =>
  rpc('director:saveLesson', lesson),
)
export const deleteLessonCommand = applicationCommand((rpc, id: DirectorLesson['id']) =>
  rpc('director:deleteLesson', { id }),
)
export const learnCommand = applicationCommand(rpc => rpc('director:learn', {}))
export const approveSuggestionCommand = applicationCommand((rpc, approval: DirectorSuggestionApproval) =>
  rpc('director:approveSuggestion', approval),
)
export const rejectSuggestionsCommand = applicationCommand((rpc, ids: ReadonlyArray<DirectorSuggestion['id']>) =>
  rpc('director:rejectSuggestions', { ids }),
)
