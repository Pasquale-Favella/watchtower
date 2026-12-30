import { RegistryContext, useAtom, useAtomSet, useAtomValue } from '@effect/atom-react'
import type {
  DirectorCheckResult,
  DirectorLesson,
  DirectorLessonDraft,
  DirectorProposalView,
  DirectorSettings,
} from '@watchtower/shared/schemas/director'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { useContext } from 'react'

import {
  type AgentScope,
  type AgentSelection,
  useWorkspaceNavigation,
  useWorkspaceQuery,
} from '@/renderer/features/workspace/public.js'
import type { IsolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { restartRpcQuery } from '@/renderer/platform/atoms/rpc-query.js'
import { remoteErrorOf, useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { useSettingsDialogStore } from '@/renderer/platform/hooks/use-settings-dialog-store.js'
import { reportOperation, showErrorToast, showSuccessToast } from '@/renderer/platform/lib/error-toast.js'
import { type Remote, remoteMap } from '@/renderer/platform/lib/remote.js'
import { useCurrencyFormatter } from '@/renderer/platform/lib/use-currency-formatter.js'
import { navigateToSection } from '@/renderer/platform/navigation.js'

import {
  approveCommand,
  chatRequest,
  checkCommand,
  deleteLessonCommand,
  directorActivitySlot,
  directorChatSlot,
  type DirectorLessonEdit,
  directorOverviewSlot,
  directorProjectAtom,
  directorProjectsSlot,
  directorSpendSlot,
  directorTabAtom,
  dismissCommand,
  newChatCommand,
  overviewRequest,
  pendingSettingsAtom,
  projectsRequest,
  proposalReplyAtom,
  saveLessonCommand,
} from './director-atoms.js'
import { changeDirectorSettings } from './director-settings.js'

export type { DirectorTab, ProposalReplyDraft } from './director-atoms.js'

export function useDirectorOverview() {
  const pending = useAtomValue(pendingSettingsAtom)
  const overview = useWorkspaceQuery(directorOverviewSlot, overviewRequest)
  return remoteMap(overview, value => (pending ? { ...value, settings: pending } : value))
}

export const useDirectorTab = () => useAtom(directorTabAtom)
export const useProposalReply = (id: DirectorProposalView['id']) => useAtom(proposalReplyAtom(id))
/** Null while all projects are shown. */
export function useDirectorProjectActivity(projectId: ProjectId | null) {
  return useWorkspaceQuery(directorActivitySlot, projectId === null ? null : { projectId })
}
export const useDirectorProject = () => useAtom(directorProjectAtom)

export function useOpenDirector() {
  const setTab = useAtomSet(directorTabAtom)
  return (waiting: number) => {
    setTab(waiting > 0 ? 'review' : 'chat')
    navigateToSection('director')
  }
}

export const useDirectorProjects = () => useWorkspaceQuery(directorProjectsSlot, projectsRequest)

export function useDirectorProjectName(projectId: string | undefined): string {
  const projects = useDirectorProjects()
  switch (projects._tag) {
    case 'Loading':
      return ''
    case 'Failed':
      return 'Project name unavailable'
    case 'Ready':
      return projects.data.find(project => project.id === projectId)?.name ?? 'Unknown project'
  }
}

/** Null until the ledger has read the agent's session files. */
export function useDirectorSpend(sessionId: string | null): Remote<string | null> {
  const { formatUsd } = useCurrencyFormatter()
  const session = useRemote(directorSpendSlot, sessionId === null ? null : { sessionId })
  return remoteMap(session, value => (value ? formatUsd(value.totalCostUSD) : null))
}

export function useDirectorSettings() {
  const registry = useContext(RegistryContext)
  const change = (value: Partial<DirectorSettings>) =>
    changeDirectorSettings(registry, current => ({ ...current, ...value }))
  return { change }
}

export function useDirectorAgentScope(agent: AgentSelection | null): AgentScope {
  const registry = useContext(RegistryContext)
  return {
    agent,
    update: change => void changeDirectorSettings(registry, current => ({ ...current, agent: change(current.agent) })),
  }
}

export function useOpenDirectorSettings() {
  const { showPane } = useSettingsDialogStore()
  return () => showPane('workspace', 'director')
}

export function useOpenProposalChat() {
  const { openChat } = useWorkspaceNavigation()
  return (proposal: Pick<DirectorProposalView, 'projectId' | 'taskId' | 'conversationId'>) => {
    openChat(proposal)
    navigateToSection('workspace')
  }
}

/** Reading it opens the chat, which starts the execution owner, so only the Chat tab does. */
export function useDirectorChat() {
  const registry = useContext(RegistryContext)
  const chat = useWorkspaceQuery(directorChatSlot, chatRequest)
  return { chat, reload: () => restartRpcQuery(registry, directorChatSlot) }
}

export function useNewDirectorChat() {
  const registry = useContext(RegistryContext)
  const opening = useAtomValue(newChatCommand.inFlightAtom) > 0
  const startNew = () =>
    reportOperation(
      'director:new-chat',
      "Couldn't start a new chat",
      newChatCommand.run(registry, undefined).then(() => restartRpcQuery(registry, directorChatSlot)),
      cause => remoteErrorOf(cause).message,
    )
  return { startNew, opening }
}

function useDirectorCommand<Arg, Value>(command: IsolatedCommand<Arg, Value>, name: string, failure: string) {
  const registry = useContext(RegistryContext)
  const running = useAtomValue(command.inFlightAtom) > 0
  /** `target` names what the command acts on, so a retry replaces only its own failure. */
  const run = (target: string, arg: Arg): Promise<boolean> =>
    reportOperation(
      `director:${name}:${target}`,
      failure,
      command.run(registry, arg).finally(() => {
        registry.set(directorOverviewSlot.refreshAtom, undefined)
        registry.set(directorActivitySlot.refreshAtom, undefined)
      }),
      cause => remoteErrorOf(cause).message,
    )
  return { run, running }
}

export function useProposalActions(proposalId: DirectorProposalView['id']) {
  const approve = useDirectorCommand(approveCommand, 'approve', "Couldn't send the reply")
  const dismiss = useDirectorCommand(dismissCommand, 'dismiss', "Couldn't skip the proposal")
  return {
    approve: (message: string | null, lesson?: DirectorLessonDraft) =>
      approve.run(proposalId, { proposalId, message, lesson }),
    dismiss: () => dismiss.run(proposalId, { proposalId }),
    settling: approve.running || dismiss.running,
  }
}

export function useLessonActions() {
  const save = useDirectorCommand(saveLessonCommand, 'lesson', "Couldn't save the lesson")
  const remove = useDirectorCommand(deleteLessonCommand, 'delete-lesson', "Couldn't delete the lesson")
  return {
    save: (lesson: DirectorLessonEdit) => save.run(lesson.id ?? 'new', lesson),
    saving: save.running,
    remove: (id: DirectorLesson['id']) => remove.run(id, id),
  }
}

const CHECK_TOAST = 'director:check'

function checkMessage(result: DirectorCheckResult): string {
  switch (result._tag) {
    case 'started':
      return result.chats === 1 ? 'Director is checking 1 chat' : `Director is checking ${result.chats} chats`
    case 'nothingStopped':
      return 'No stopped chat needs a check'
    case 'busy':
      return 'Director is already working'
    case 'noAgent':
      return 'Choose an agent for Director first'
    case 'noProjects':
      return 'Choose the projects Director follows first'
  }
}

export function useCheckNow() {
  const registry = useContext(RegistryContext)
  const openSettings = useOpenDirectorSettings()
  const checking = useAtomValue(checkCommand.inFlightAtom) > 0
  const check = () =>
    checkCommand
      .run(registry, undefined)
      .then(result => {
        if (result._tag === 'noAgent' || result._tag === 'noProjects')
          showErrorToast(CHECK_TOAST, checkMessage(result), null, { label: 'Open settings', onClick: openSettings })
        else showSuccessToast(CHECK_TOAST, checkMessage(result))
      })
      .catch((cause: unknown) => showErrorToast(CHECK_TOAST, "Couldn't start a check", remoteErrorOf(cause).message))
  return { check, checking }
}
