import {
  type EditorChoice,
  type ExternalEditorPicker,
  SYSTEM_EDITOR_CHOICE,
} from '../checkout-navigation/use-external-editors.js'

/** The editors the picker offers: every detected one, then the operating system's default app. */
export function editorChoices(picker: ExternalEditorPicker): EditorChoice[] {
  return [...(picker.editors._tag === 'Ready' ? picker.editors.data : []), SYSTEM_EDITOR_CHOICE]
}

/** Why the primary action cannot run, or null when it can. */
export function openUnavailableReason(picker: ExternalEditorPicker): string | null {
  if (picker.preferred) return null
  if (picker.editors._tag === 'Loading') return 'Looking for installed editors…'
  if (picker.editors._tag === 'Failed') return picker.editors.error.message
  return 'No code editors found. Install one, then refresh the list.'
}
