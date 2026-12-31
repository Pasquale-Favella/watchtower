import { taskTitleFromPrompt } from '@watchtower/shared/lib/task-title'
import type { ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { NO_PROJECT_LABEL } from '@watchtower/shared/schemas/workspace-chat-search'
import { type ComponentType, useMemo, useRef } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Popover } from '@/renderer/components/ui/popover'
import type { WorkspaceRequest } from '@/renderer/features/workspace/lib.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import type { AgentPickerControl } from '../composer/AgentPicker.js'
import {
  ComposerActions,
  ComposerAgentPicker,
  ComposerAttachmentNotice,
  ComposerCheckoutStrip,
  ComposerContextStrip,
  ComposerInput,
  ComposerPermissionsChip,
  ComposerRoot,
  ComposerSendButton,
} from '../composer/Composer.js'
import { shouldSubmitComposerKey } from '../composer/composer-state.js'
import type { CreationIntent } from '../composer/new-chat-creation.js'
import { useComposerDraftRef } from '../composer/use-composer-draft-ref.js'
import { useNewChatCheckout } from '../composer/use-new-chat-checkout.js'
import { useNewChatCreation } from '../composer/use-new-chat-creation.js'
import { useNewChatProjectPicker } from '../composer/use-new-chat-project-picker.js'
import { CheckoutStrip } from '../composer/WorkspaceCheckoutStrip.js'
import { useSelectedConnectionInspection, useWorkspaceConnections } from '../connections/connection-hooks.js'
import {
  ChatHeader,
  ChatHeaderBreadcrumb,
  ChatHeaderProject,
  ChatHeaderTitle,
  ChatHeaderToggles,
} from '../conversation/chat-header.js'
import {
  ChatHeaderDetailsToggle,
  ChatHeaderPanelToggle,
  ChatHeaderTerminalToggle,
} from '../conversation/chat-header-toggles.js'
import { isDiffAvailable } from '../conversation/diff-availability.js'
import {
  CONVERSATION_DETAILS_LANE_STYLE,
  useConversationDetailsLayout,
} from '../conversation-details/use-conversation-details-layout.js'
import { useConversationDetailsVisibility } from '../conversation-details/use-conversation-details-visibility.js'
import { WorkspaceConversationDetails } from '../conversation-details/WorkspaceConversationDetails.js'
import { resolveAccessMode } from '../model-picker/access-mode.js'
import { useWorkspaceAgentPreferences } from '../model-picker/agent-preferences.js'
import { configOptionsForModel, configValuesForOptions } from '../model-picker/config-values.js'
import { useAgentChoice } from '../model-picker/use-agent-choice.js'
import { ChatPaletteCommands } from '../palette/ChatPaletteCommands.js'
import { useDraftPanelContext } from '../panel-host/use-workspace-panel-context.js'
import { useWorkspacePanelResources } from '../panel-host/use-workspace-panel-resources.js'
import type { WorkspaceImageContext } from '../panel-host/WorkspaceImageAnnotation.js'
import { WorkspacePanelHost } from '../panel-host/WorkspacePanelHost.js'
import { WorkspaceProjectPicker } from '../projects/WorkspaceProjectPicker.js'
import { parseWorkspacePromptCommand } from '../prompt/prompt-command.js'
import { usePromptAttachments } from '../prompt/prompt-context-hooks.js'
import { attachmentPromptToken, filePromptToken, promptWithAttachments } from '../prompt/prompt-editor.js'
import type { PromptInputHandle } from '../prompt/WorkspacePromptEditor.js'
import { promptWithReviewComments, reviewCommentsIncludedInPrompt } from '../review/review-comments.js'
import { useReviewComments } from '../review/use-review-comments.js'
import { useRightPanel } from '../right-panel/use-right-panel.js'
import { useTerminalDrawer } from '../terminal/use-terminal-drawer.js'
import { type TerminalExcerpt, WorkspaceTerminalDrawer } from '../terminal/WorkspaceTerminalDrawer.js'
import { useNewChatDraft, useNewChatProject } from './new-chat-hooks.js'
import { NEW_CHAT_DRAFT_MAX_LENGTH } from './new-chat-state.js'

type Props = {
  readonly projectId: ProjectId | null
  readonly onStarted: (projectId: ProjectId, taskId: TaskId, conversationId: ConversationId) => void
  readonly onProjectChange?: (projectId: ProjectId | null) => void
  readonly coach?: {
    /** True while the first message is being created and admitted, so New chat cannot discard it mid-start. */
    readonly onStartingChange: (starting: boolean) => void
    /** Replaces the generic heading above the composer; its controls seed the composer. */
    readonly Welcome: ComponentType<{ readonly onSeed: (prompt: string) => void; readonly disabled: boolean }>
  }
}

const projectRequest = (projectId: ProjectId | null): WorkspaceRequest<'workspace:getProject'> | null =>
  projectId ? { projectId } : null

export function WorkspaceNewChat({ projectId, onStarted, onProjectChange, coach }: Props) {
  const panelContext = useDraftPanelContext(projectId, !coach)
  const projectReadRequest = useMemo(() => projectRequest(projectId), [projectId])
  const project = useNewChatProject(projectReadRequest)
  const projectData = remoteData(project)
  // Without a Project, or in a plain folder, there is no Git history to compare.
  const diffAvailable = projectId !== null && isDiffAvailable(projectData)
  const panel = useRightPanel(coach ? null : panelContext.key, { diffAvailable })
  const terminal = useTerminalDrawer(panelContext.target, !coach)
  const resources = useWorkspacePanelResources(panelContext.key, panel, undefined, !coach)
  const { measureContainer, mode: detailsMode } = useConversationDetailsLayout()
  const {
    open: detailsOpen,
    setOpen: setDetailsOpen,
    toggle: toggleDetails,
  } = useConversationDetailsVisibility(panelContext.key, detailsMode)
  const newChatDraft = useNewChatDraft(Boolean(coach))
  const { draft, setDraft } = newChatDraft
  const attachments = usePromptAttachments(coach ? 'coach-new-chat' : 'new-chat')
  const reviewComments = useReviewComments(panelContext.key)
  const promptRef = useRef<PromptInputHandle>(null)
  const agentPickerRef = useRef<AgentPickerControl>(null)
  const {
    connectionId,
    setConnectionId,
    modelId,
    setModelId,
    modeId,
    setModeId,
    configValues: rememberedConfigValues,
    setConfigValue,
    accessMode,
    setAccessMode,
  } = useWorkspaceAgentPreferences()
  const connections = useWorkspaceConnections()
  const connectionsData = remoteData(connections)
  const selectedConnection = connectionsData?.items.find(item => item.connectionId === connectionId) ?? null
  // Only a detected connection is inspected; a remembered one that is gone stays idle.
  const inspect = useSelectedConnectionInspection(selectedConnection ? connectionId : null)
  const inspection = inspect.inspection && remoteData(inspect.inspection)
  const inspectionError = inspect.inspection && remoteErrorMessage(inspect.inspection)
  const inspected = inspection?.connectionId === connectionId ? inspection : null
  // The picker resolves the same choice from the same input, so what is submitted is what it shows.
  const { resolved: agentChoice } = useAgentChoice({
    connections: connectionsData?.items ?? [],
    connectionId,
    modelId,
    modeId,
    inspection: inspected,
  })
  const capabilities = inspected?.capabilities
  const configOptions = configOptionsForModel({
    options: capabilities?.configOptions ?? [],
    models: capabilities?.models.items ?? null,
    modelId: agentChoice.modelId,
  })
  const canSubmit = Boolean(
    selectedConnection &&
    inspected &&
    inspected.driverId === selectedConnection.driverId &&
    capabilities?.openSession.support === 'supported' &&
    capabilities.submit.support === 'supported',
  )
  const access = resolveAccessMode(accessMode, inspected?.accessModes)
  const attachmentBlocked = attachments.items.some(item =>
    item.mediaType.startsWith('image/') ? !capabilities?.promptContent?.images : !capabilities?.promptContent?.files,
  )
  const selectedProject = projectData?.project.isScratch ? null : (projectData?.project ?? null)
  const projectPicker = useNewChatProjectPicker(selectedProject, !coach)
  const archivedProject = selectedProject?.archivedAt ? selectedProject : null
  const gitProject = Boolean(
    projectId && selectedProject && !archivedProject && projectData?.mainCheckout.kind !== 'directory',
  )
  const checkout = useNewChatCheckout(projectId, projectData?.mainCheckout.id, gitProject)
  const draftRef = useComposerDraftRef(draft)
  const creation = useNewChatCreation({
    coach,
    attachments,
    reviewComments,
    resources,
    draftRef,
    draft: newChatDraft,
    currentProject: projectData,
    onStarted,
  })
  const { intent, creating, starting, error, createAndStart } = creation

  const writeDraft = (text: string): void => {
    draftRef.current = text
    setDraft(text)
  }
  const appendToDraft = (addition: string): void => {
    writeDraft(`${draftRef.current}${draftRef.current ? '\n\n' : ''}${addition}`)
    promptRef.current?.focus()
  }
  const addTerminalExcerpt = (excerpt: TerminalExcerpt & { readonly label: string }): void => {
    appendToDraft(`${excerpt.label}, lines ${excerpt.lineStart}-${excerpt.lineEnd}:\n${excerpt.text}`)
  }
  const referencePath = (path: string): void => {
    const text = draftRef.current
    writeDraft(`${text}${text && !/\s$/.test(text) ? ' ' : ''}${filePromptToken(path)}`)
    promptRef.current?.focus()
  }
  const addImage = async (image: WorkspaceImageContext): Promise<void> => {
    const separator = image.dataUrl.indexOf(',')
    const item = await attachments.importFile({
      name: 'workspace-screenshot.png',
      mediaType: 'image/png',
      data: image.dataUrl.slice(separator + 1),
      ...(image.annotation ? { annotation: image.annotation } : {}),
    })
    attachments.add(item)
    appendToDraft(image.annotation ? attachmentPromptToken(item) : `${image.text}\n\n${attachmentPromptToken(item)}`)
  }
  const seedPrompt = (prompt: string) => {
    const text = prompt.slice(0, NEW_CHAT_DRAFT_MAX_LENGTH)
    if (promptRef.current) {
      promptRef.current.setValue(text)
      promptRef.current.focus()
    } else {
      writeDraft(text)
    }
  }

  const submit = () => {
    const promptCommand = parseWorkspacePromptCommand(draft, [])
    if (promptCommand?.kind === 'model') {
      writeDraft('')
      agentPickerRef.current?.open(promptCommand.query)
      return
    }
    if (promptCommand?.kind === 'clear') return
    const prompt = promptWithReviewComments(promptWithAttachments(draft, attachments.items), reviewComments.items)
    if (
      !prompt ||
      attachmentBlocked ||
      !selectedConnection ||
      !canSubmit ||
      creating ||
      starting ||
      !projectReady ||
      intent
    )
      return
    const nextCreation: CreationIntent = {
      commandId: crypto.randomUUID(),
      projectId,
      checkoutId: projectId ? (projectData?.mainCheckout.id ?? null) : null,
      connectionId: selectedConnection.connectionId,
      driverId: selectedConnection.driverId,
      modelId: agentChoice.modelId || null,
      modeId: agentChoice.modeId || null,
      configValues: configValuesForOptions(configOptions, rememberedConfigValues),
      accessMode: access.mode,
      worktree:
        projectId && checkout.mode === 'worktree'
          ? { commandId: crypto.randomUUID(), baseBranch: checkout.shownBranch ?? 'HEAD' }
          : null,
      title: taskTitleFromPrompt(prompt),
      prompt,
      draftValue: draft,
      attachments: [...attachments.items],
      startCommandId: crypto.randomUUID(),
      terminalTarget: panelContext.target,
      panelKey: panelContext.key,
      reviewComments: [...reviewCommentsIncludedInPrompt(prompt, reviewComments.items)],
    }
    createAndStart(nextCreation)
  }

  const projectReady =
    projectId === null
      ? true
      : Boolean(
          projectData &&
          !remoteErrorMessage(project) &&
          projectData.project.id === projectId &&
          !projectData.project.archivedAt,
        )
  const keyDown = (event: globalThis.KeyboardEvent) => {
    if (!shouldSubmitComposerKey({ key: event.key, shiftKey: event.shiftKey, isComposing: event.isComposing })) return
    event.preventDefault()
    // The Enter that adds a Project can still be held when the focus lands here.
    if (!event.repeat) submit()
  }
  const selectProject = (projectId: ProjectId | null) => {
    onProjectChange?.(projectId)
    promptRef.current?.focus()
  }
  const permissionsChip = (
    <ComposerPermissionsChip size="xs" mode={access.mode} options={access.options} onChange={setAccessMode} />
  )

  return (
    <Popover open={!coach && detailsOpen && detailsMode === 'popover'} onOpenChange={setDetailsOpen}>
      {!coach && (
        <ChatHeader>
          <ChatHeaderBreadcrumb>
            <ChatHeaderProject>{selectedProject?.name ?? NO_PROJECT_LABEL}</ChatHeaderProject>
            <ChatHeaderTitle>New chat</ChatHeaderTitle>
          </ChatHeaderBreadcrumb>
          <ChatHeaderToggles>
            <ChatHeaderDetailsToggle open={detailsOpen} mode={detailsMode} onToggle={toggleDetails} />
            <ChatHeaderTerminalToggle open={terminal.open} onToggle={terminal.toggle} />
            <ChatHeaderPanelToggle open={panel.open} onToggle={panel.toggle} />
          </ChatHeaderToggles>
        </ChatHeader>
      )}
      {!coach && (
        <ChatPaletteCommands
          diffAvailable={diffAvailable && checkout.mode === 'local'}
          panel={panel}
          onToggleDetails={toggleDetails}
          onToggleTerminal={terminal.toggle}
          onOpenBrowser={() => resources.openBrowser()}
        />
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={measureContainer}
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${!coach && panel.maximized ? 'min-[980px]:hidden' : ''}`}
        >
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div
              className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
              style={!coach && detailsOpen && detailsMode === 'inline' ? CONVERSATION_DETAILS_LANE_STYLE : undefined}
            >
              <div className="flex min-h-0 flex-1 scrollbar-gutter-stable items-center-safe justify-center overflow-auto py-8 ps-4 pe-[calc(1rem+var(--chat-lane-inset-end,0px))]">
                <section className="max-w-chat w-full" aria-label="New chat">
                  {coach && <coach.Welcome onSeed={seedPrompt} disabled={creating || starting || Boolean(intent)} />}
                  {!coach && (
                    <div className="mb-8 flex flex-col items-center gap-2 text-center">
                      {projectId && selectedProject && !archivedProject ? (
                        <>
                          <h2 className="flex w-full flex-wrap items-baseline justify-center gap-x-2 text-2xl font-normal tracking-tight sm:text-3xl">
                            <span>What should we build in</span>
                            <WorkspaceProjectPicker
                              projectId={projectId}
                              label={selectedProject.name}
                              projects={projectPicker.projects}
                              hasMore={projectPicker.hasMore}
                              disabled={creating || starting}
                              onSelect={selectProject}
                              onLoadMore={projectPicker.loadMore}
                              onRefresh={projectPicker.refresh}
                            />
                            <span>?</span>
                          </h2>
                          <button
                            type="button"
                            disabled={creating || starting}
                            className="text-muted-foreground hover:text-foreground rounded text-sm outline-none focus-visible:ring-2"
                            onClick={() => selectProject(null)}
                          >
                            or start without a project
                          </button>
                        </>
                      ) : (
                        <>
                          <h2 className="text-2xl font-normal tracking-tight sm:text-3xl">What should we work on?</h2>
                          <div className="text-muted-foreground text-sm">
                            <WorkspaceProjectPicker
                              projectId={null}
                              label={NO_PROJECT_LABEL}
                              projects={projectPicker.projects}
                              hasMore={projectPicker.hasMore}
                              disabled={creating || starting}
                              onSelect={selectProject}
                              onLoadMore={projectPicker.loadMore}
                              onRefresh={projectPicker.refresh}
                            />
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  <ComposerRoot
                    scope={{ projectId, connectionId }}
                    value={draft}
                    onChange={writeDraft}
                    onKeyDown={keyDown}
                    maxLength={NEW_CHAT_DRAFT_MAX_LENGTH}
                    attachments={attachments}
                    mentions={coach ? 'no-files' : 'all'}
                    inputRef={promptRef}
                    agentPickerRef={agentPickerRef}
                    reviewOwnerKey={coach ? undefined : panelContext.key}
                    onOpenFile={coach ? undefined : panel.openFile}
                    autoFocus
                  >
                    <ComposerInput>
                      <ComposerAgentPicker
                        connections={connectionsData?.items ?? []}
                        connectionId={connectionId}
                        modelId={modelId}
                        modeId={modeId}
                        configValues={rememberedConfigValues}
                        inspection={inspected}
                        pending={inspect.pending}
                        access={{ ...access, onChange: setAccessMode }}
                        onConnectionChange={setConnectionId}
                        onModelChange={id => {
                          setModelId(id, inspected?.capabilities.configOptions ?? [])
                          setModeId('')
                        }}
                        onModeChange={setModeId}
                        onConfigValueChange={setConfigValue}
                      />
                      <ComposerActions>
                        <ComposerSendButton
                          disabled={
                            !promptWithReviewComments(
                              promptWithAttachments(draft, attachments.items),
                              reviewComments.items,
                            ) ||
                            attachmentBlocked ||
                            !canSubmit ||
                            creating ||
                            starting ||
                            !projectReady ||
                            Boolean(intent)
                          }
                          onClick={submit}
                        />
                      </ComposerActions>
                    </ComposerInput>
                    <ComposerContextStrip>
                      {gitProject ? (
                        <ComposerCheckoutStrip
                          mode={checkout.mode}
                          onModeChange={checkout.chooseMode}
                          branch={checkout.shownBranch}
                          branches={remoteData(checkout.branches)}
                          pending={checkout.switchPending}
                          disabled={creating || starting || checkout.switchPending}
                          onBranchSelect={checkout.selectBranch}
                          error={remoteErrorMessage(checkout.branches)}
                          trailing={permissionsChip}
                        />
                      ) : (
                        <div className="ms-auto">{permissionsChip}</div>
                      )}
                    </ComposerContextStrip>
                  </ComposerRoot>
                  {attachmentBlocked && <ComposerAttachmentNotice />}
                  {inspected && !canSubmit && (
                    <p className="text-muted-foreground mt-3 text-center text-xs" role="status">
                      This agent cannot start a conversation with the selected setup.
                    </p>
                  )}
                  {(error || inspectionError) && (
                    <div className="mt-3 flex items-center justify-center gap-2 text-sm" role="alert">
                      <span className="text-destructive">{error ?? inspectionError}</span>
                      {intent && !creating && (
                        <Button type="button" size="sm" variant="outline" onClick={creation.retry}>
                          Retry
                        </Button>
                      )}
                    </div>
                  )}
                  {(projectPicker.error || remoteErrorMessage(connections) || remoteErrorMessage(project)) && (
                    <p className="text-destructive mt-3 text-center text-sm" role="alert">
                      {projectPicker.error || remoteErrorMessage(connections) || remoteErrorMessage(project)}
                    </p>
                  )}
                  {archivedProject && (
                    <div className="mt-3 flex items-center justify-center gap-2 text-sm" role="status">
                      <span>This Project is archived.</span>
                      <Button type="button" size="sm" variant="outline" onClick={() => onProjectChange?.(null)}>
                        Continue with No project
                      </Button>
                    </div>
                  )}
                </section>
              </div>
              {!coach && (
                <WorkspaceConversationDetails
                  open={detailsOpen}
                  mode={detailsMode}
                  projectId={projectReady ? (projectId ?? undefined) : undefined}
                  checkoutId={projectData?.mainCheckout.id}
                  workspacePath={projectData?.mainCheckout.path}
                  isScratch={!selectedProject}
                  onOpenFiles={() => panel.openSurface('files')}
                  onOpenDiff={diffAvailable && checkout.mode === 'local' ? () => panel.openSurface('diff') : undefined}
                  onOpenPullRequests={() => panel.openSurface('pull-requests')}
                  checkoutControls={
                    gitProject ? (
                      <CheckoutStrip
                        layout="details"
                        workspacePath={projectData?.mainCheckout.path}
                        mode={checkout.mode}
                        onModeChange={checkout.chooseMode}
                        branch={checkout.shownBranch}
                        branches={remoteData(checkout.branches)}
                        pending={checkout.switchPending}
                        disabled={creating || starting || checkout.switchPending}
                        onBranchSelect={checkout.selectBranch}
                        error={remoteErrorMessage(checkout.branches)}
                      />
                    ) : undefined
                  }
                />
              )}
            </div>
            {!coach && (
              <WorkspaceTerminalDrawer
                target={panelContext.target}
                open={terminal.open}
                onOpenLink={url => resources.openBrowser(url)}
                onAddToChat={addTerminalExcerpt}
              />
            )}
          </div>
        </div>
        {!coach && (
          <WorkspacePanelHost
            projectId={projectReady ? (projectId ?? undefined) : undefined}
            diffAvailable={diffAvailable}
            panel={panel}
            resources={resources}
            ownerKey={panelContext.key}
            terminalTarget={panelContext.target}
            onToggleTerminal={terminal.toggle}
            onAddImage={addImage}
            onReferenceText={appendToDraft}
            onReferencePath={referencePath}
            onAddToChat={addTerminalExcerpt}
          />
        )}
      </div>
    </Popover>
  )
}
