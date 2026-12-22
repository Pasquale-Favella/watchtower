import {
  type EditorChoice,
  type ExternalEditorPicker,
  SYSTEM_EDITOR_CHOICE,
} from '../checkout-navigation/use-external-editors.js'

export function editorChoices(picker: ExternalEditorPicker): EditorChoice[] {
  return [...(picker.editors._tag === 'Ready' ? picker.editors.data : []), SYSTEM_EDITOR_CHOICE]
}

export function openUnavailableReason(picker: ExternalEditorPicker): string | null {
  if (picker.preferred) return null
  if (picker.editors._tag === 'Loading') return 'Looking for installed editors…'
  if (picker.editors._tag === 'Failed') return picker.editors.error.message
  return 'No code editors found. Install one, then refresh the list.'
}
