import { RegistryContext, useAtom, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { CheckoutEditor } from '@watchtower/shared/rpc/checkout-navigation'
import type { ExternalEditor, ExternalEditorIcon } from '@watchtower/shared/schemas/external-editors'
import { useContext, useEffect } from 'react'

import { pinWindowAtom, remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { type Remote, remoteData } from '@/renderer/platform/lib/remote.js'

import { externalEditorsQueryAtom, preferredEditorAtom, refreshExternalEditorsAtom } from './external-editor-atoms.js'

/** One entry of the editor picker: a detected editor, or the operating system's default app. */
export interface EditorChoice {
  readonly id: CheckoutEditor
  readonly label: string
  readonly icon: ExternalEditorIcon | 'system'
}

export const SYSTEM_EDITOR_CHOICE: EditorChoice = { id: 'system', label: 'Default app', icon: 'system' }

/**
 * The editor a plain "Open" uses: the remembered choice while it is still installed (the default app always is),
 * else the first detected editor, else none.
 */
export function effectivePreferredEditor(
  preferred: CheckoutEditor | null,
  editors: ReadonlyArray<ExternalEditor> | null,
): EditorChoice | null {
  if (preferred === 'system') return SYSTEM_EDITOR_CHOICE
  const detected = editors ?? []
  return detected.find(editor => editor.id === preferred) ?? detected[0] ?? null
}

export interface ExternalEditorPicker {
  /** The installed editors, in preference order. */
  readonly editors: Remote<ReadonlyArray<ExternalEditor>>
  /** What the primary "Open" action uses; null while nothing is installed (or the list is still loading). */
  readonly preferred: EditorChoice | null
  readonly remember: (editor: CheckoutEditor) => void
  /** Probes the machine again (after installing an editor). */
  readonly refresh: () => void
  readonly refreshing: boolean
}

/** The installed editors and the remembered choice, shared by every file view in the window. */
export function useExternalEditors(): ExternalEditorPicker {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, refreshExternalEditorsAtom), [registry])
  const editors = remoteOf(useAtomValue(externalEditorsQueryAtom))
  const [preferredId, setPreferred] = useAtom(preferredEditorAtom)
  const refresh = useAtomSet(refreshExternalEditorsAtom)
  const refreshing = useAtomValue(refreshExternalEditorsAtom).waiting
  return {
    editors,
    preferred: effectivePreferredEditor(preferredId, remoteData(editors)),
    remember: setPreferred,
    refresh: () => refresh(undefined),
    refreshing,
  }
}
