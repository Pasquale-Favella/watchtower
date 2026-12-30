import type {
  DirectorLesson,
  DirectorLessonDraft,
  DirectorLessonScope,
  DirectorProposal,
  DirectorSettings,
} from '@watchtower/shared/schemas/director'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'

import { registerScopedWorkspaceQueries } from '@/renderer/features/workspace/public.js'
import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'
import { type SessionRequest, sessionRequestKey } from '@/renderer/platform/lib/query-keys.js'

const PROJECTS_PAGE = 50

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

export const chatRequest = {}
/** Opens the chat on its first read. Not polled: only New chat replaces it. */
export const directorChatSlot = createRpcQuerySlot({
  key: () => 'director-chat',
  query: (_: typeof chatRequest, serializationKey) =>
    ApplicationClient.query('director:openChat', { fresh: false }, { serializationKey }),
})

const listProjects = Effect.gen(function* () {
  const rpc = yield* ApplicationClient
  const projects: Array<WorkspaceProjectReadPage['items'][number]> = []
  let afterId: ProjectId | undefined
  do {
    const page = yield* rpc('workspace:listProjects', { options: { limit: PROJECTS_PAGE, afterId } })
    projects.push(...page.items)
    afterId = page.nextAfterId ?? undefined
  } while (afterId)
  return projects.filter(project => !project.isScratch)
})

export const projectsRequest = {}
/** Archived Projects too: a lesson, a proposal or the settings can still name one. */
export const directorProjectsSlot = createRpcQuerySlot({
  key: () => 'director-projects',
  query: () => ApplicationClient.runtime.atom(listProjects),
})

registerScopedWorkspaceQueries([directorOverviewSlot, directorActivitySlot, directorProjectsSlot])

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

type DirectorCall<Arg, Value, Failure> = (
  rpc: Effect.Success<typeof ApplicationClient>,
  arg: Arg,
) => Effect.Effect<Value, Failure>

/** `ApplicationClient.mutation` is one shared atom per tag, so a second run would start from the first one's result. */
const command = <Arg, Value, Failure>(call: DirectorCall<Arg, Value, Failure>) =>
  isolatedCommand(() =>
    ApplicationClient.runtime.fn<Arg>()(arg => Effect.flatMap(ApplicationClient, rpc => call(rpc, arg))),
  )

export const saveSettingsCommand = command((rpc, settings: DirectorSettings) => rpc('director:saveSettings', settings))
export const newChatCommand = command(rpc => rpc('director:openChat', { fresh: true }))
export const checkCommand = command(rpc => rpc('director:checkNow', {}))
export const approveCommand = command((rpc, answer: DirectorApproval) => rpc('director:approve', answer))
export const dismissCommand = command((rpc, answer: Pick<DirectorApproval, 'proposalId'>) =>
  rpc('director:dismiss', answer),
)
export const saveLessonCommand = command((rpc, lesson: DirectorLessonEdit) => rpc('director:saveLesson', lesson))
export const deleteLessonCommand = command((rpc, id: DirectorLesson['id']) => rpc('director:deleteLesson', { id }))
