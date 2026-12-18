import { HARNESS_KINDS, type HarnessKind, type HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'

/**
 * What the picker's welcome panel says when no agent is previewed:
 * - `choose`: agents are available, pick one;
 * - `agent-unavailable`: the agent this chat uses is gone from the list (disabled in Settings or uninstalled);
 * - `all-disabled`: none is available and some were turned off in Settings > Providers;
 * - `none-detected`: none is available and nothing was turned off, so none is installed.
 * The connection list omits disabled agents, so the Harness Settings tell the last two apart.
 */
export type AgentSetupState =
  | { readonly kind: 'choose' }
  | { readonly kind: 'agent-unavailable'; readonly locked: boolean }
  | { readonly kind: 'all-disabled'; readonly disabled: readonly HarnessKind[] }
  | { readonly kind: 'none-detected' }

export function agentSetupState(input: {
  readonly connectionCount: number
  readonly settings: HarnessSettingsView | null
  /** True when the selected or locked connection is not in the connection list. */
  readonly selectionUnavailable?: boolean
  /** True when the Conversation is bound to its agent, so no other agent can be picked. */
  readonly locked?: boolean
}): AgentSetupState {
  if (input.selectionUnavailable) return { kind: 'agent-unavailable', locked: input.locked === true }
  if (input.connectionCount > 0) return { kind: 'choose' }
  const disabled = HARNESS_KINDS.filter(kind => input.settings?.instances[kind]?.enabled === false)
  return disabled.length > 0 ? { kind: 'all-disabled', disabled } : { kind: 'none-detected' }
}

export interface AgentSetupCopy {
  readonly title: string
  readonly body: string
  /** Label of the button that opens Settings > Providers, when that is the way forward. */
  readonly settingsAction: string | null
}

export function agentSetupCopy(state: AgentSetupState): AgentSetupCopy {
  switch (state.kind) {
    case 'choose':
      return {
        title: "Let's set up your agent",
        body: 'Pick an agent on the left, then choose its model and effort here.',
        settingsAction: null,
      }
    case 'all-disabled':
      return {
        title: 'All agents are turned off',
        body: 'Every detected agent is disabled in Settings > Providers. Turn one on to use it here.',
        settingsAction: 'Open Providers settings',
      }
    case 'agent-unavailable':
      return {
        title: 'This chat’s agent is unavailable',
        body: state.locked
          ? 'It may be turned off in Settings > Providers or no longer installed. Your chat is kept. Start a new chat to use another agent.'
          : 'It may be turned off in Settings > Providers or no longer installed. Pick another agent on the left.',
        settingsAction: 'Open Providers settings',
      }
    case 'none-detected':
      return {
        title: "Let's set up your agent",
        body: 'Install and sign in to a supported coding agent, then reopen this picker to get started.',
        settingsAction: null,
      }
  }
}

/** Trigger label while the picker has no connection to name. */
export function agentTriggerFallbackLabel(state: AgentSetupState): string {
  switch (state.kind) {
    case 'all-disabled':
      return 'No agent enabled'
    case 'none-detected':
      return 'No agent detected'
    case 'agent-unavailable':
      return 'Agent unavailable'
    case 'choose':
      return 'Choose an agent'
  }
}
