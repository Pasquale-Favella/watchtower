import type { AutomationView } from '@watchtower/shared/schemas/automation'
import { useState } from 'react'

/** Keeps the automation as it was when opened, so a change behind the dialog never replaces what the user is writing. */
export function useAutomationEditor() {
  const [editor, setEditor] = useState<{ readonly open: boolean; readonly automation?: AutomationView | undefined }>({
    open: false,
  })
  return {
    open: (automation?: AutomationView) => setEditor({ open: true, automation }),
    dialog: { ...editor, onClose: () => setEditor(current => ({ ...current, open: false })) },
  }
}
