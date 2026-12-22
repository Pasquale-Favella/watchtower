import { useAtomSet } from '@effect/atom-react'

import { navigateToVertical } from '@/renderer/platform/navigation.js'

import { useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'
import { appendNewChatDraftAtom } from './new-chat-atoms.js'

/** Only fills the draft: nothing is sent until the user submits it. */
export function useNewChatHandoff(): (prompt: string) => void {
  const appendToDraft = useAtomSet(appendNewChatDraftAtom)
  const { selectTask } = useWorkspaceNavigation()
  return prompt => {
    appendToDraft(prompt)
    selectTask(null)
    navigateToVertical('workspace')
  }
}
