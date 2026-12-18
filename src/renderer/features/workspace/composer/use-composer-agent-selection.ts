import { useState } from 'react'

import { withoutModelSpecificConfigValues } from '../model-picker/config-values.js'
import type { useWorkspaceDraft } from '../drafts/use-workspace-draft.js'

type DraftPreferences = ReturnType<typeof useWorkspaceDraft>
type ConfigOptions = Parameters<typeof withoutModelSpecificConfigValues>[1]

/**
 * The agent, model and effort picked in a Conversation's composer before they reach its saved preferences. A pick
 * is saved at once; the local copy shows it until the saved preference catches up.
 */
export function useComposerAgentSelection(setPreferences: DraftPreferences['setPreferences']) {
  const [connectionId, setConnectionId] = useState('')
  const [modelId, setModelId] = useState<string | null>(null)
  const [modeId, setModeId] = useState<string | null>(null)

  /**
   * Switches to another agent in `checkoutId`. Leaving the agent of the Conversation's native session asks for a
   * fresh session handed off from it; returning to it resumes the session.
   */
  function chooseConnection(
    id: string,
    checkoutId: string,
    continuation: { readonly connectionId: string; readonly nativeSessionId: string } | null,
  ): void {
    setConnectionId(id)
    setModelId('')
    setModeId('')
    setPreferences({
      checkoutId,
      connectionId: id,
      modelId: '',
      modeId: '',
      configValues: {},
      ...(continuation && id !== continuation.connectionId
        ? { resumeNativeContext: false, resumeSessionId: continuation.nativeSessionId }
        : { resumeNativeContext: true, resumeSessionId: '' }),
    })
  }

  /** Cancels a pending handoff by going back to the session's agent. */
  function keepConnection(id: string, checkoutId: string): void {
    setConnectionId(id)
    setModelId('')
    setModeId('')
    setPreferences({
      checkoutId,
      connectionId: id,
      modelId: '',
      modeId: '',
      configValues: {},
      resumeNativeContext: true,
      resumeSessionId: '',
    })
  }

  function chooseModel(
    id: string,
    configValues: Readonly<Record<string, string>>,
    declaredConfigOptions: ConfigOptions,
  ): void {
    setModelId(id)
    setModeId('')
    setPreferences({
      modelId: id,
      modeId: '',
      configValues: withoutModelSpecificConfigValues(configValues, declaredConfigOptions),
    })
  }

  function chooseMode(id: string): void {
    setModeId(id)
    setPreferences({ modeId: id })
  }

  return { connectionId, modelId, modeId, chooseConnection, keepConnection, chooseModel, chooseMode }
}
