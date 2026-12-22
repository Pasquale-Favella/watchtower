import { useState } from 'react'

import type { useWorkspaceDraft } from '../drafts/use-workspace-draft.js'
import { withoutModelSpecificConfigValues } from '../model-picker/config-values.js'

type DraftPreferences = ReturnType<typeof useWorkspaceDraft>
type ConfigOptions = Parameters<typeof withoutModelSpecificConfigValues>[1]

/** Leaves the model and effort to what the Conversation last ran with on the agent, or to the remembered choice. */
const NO_CHOICE = { modelId: undefined, modeId: undefined, configValues: undefined }

/** A pick is saved at once; the local copy shows it until the saved preference catches up. */
export function useComposerAgentSelection(setPreferences: DraftPreferences['setPreferences']) {
  const [connectionId, setConnectionId] = useState('')
  const [modelId, setModelId] = useState<string | null>(null)
  const [modeId, setModeId] = useState<string | null>(null)

  /**
   * Leaving the agent of the native session asks for a fresh session handed off from it; returning resumes the session.
   */
  function chooseConnection(
    id: string,
    checkoutId: string,
    continuation: { readonly connectionId: string; readonly nativeSessionId: string } | null,
  ): void {
    setConnectionId(id)
    setModelId(null)
    setModeId(null)
    setPreferences({
      checkoutId,
      connectionId: id,
      ...NO_CHOICE,
      ...(continuation && id !== continuation.connectionId
        ? { resumeNativeContext: false, resumeSessionId: continuation.nativeSessionId }
        : { resumeNativeContext: true, resumeSessionId: '' }),
    })
  }

  function keepConnection(id: string, checkoutId: string): void {
    setConnectionId(id)
    setModelId(null)
    setModeId(null)
    setPreferences({
      checkoutId,
      connectionId: id,
      ...NO_CHOICE,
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

  /** An effort belongs to the model it was picked for, which may be one nobody saved for this Conversation yet. */
  function chooseMode(id: string, forModelId: string): void {
    setModelId(forModelId)
    setModeId(id)
    setPreferences({ modelId: forModelId, modeId: id })
  }

  return { connectionId, modelId, modeId, chooseConnection, keepConnection, chooseModel, chooseMode }
}
