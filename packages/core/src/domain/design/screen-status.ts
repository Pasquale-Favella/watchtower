import {
  type DesignAuthor,
  type DesignScreen,
  designScreenChanged,
  type DesignScreenStatus,
} from '@watchtower/shared/schemas/design'

type StatusFacts = Pick<DesignScreen, 'status' | 'version' | 'approvedVersion'>

/**
 * Null when the author may not make this change: only the user approves, and an agent marks as implemented only what
 * the user approved.
 */
export function moveScreenStatus(
  screen: StatusFacts,
  status: DesignScreenStatus,
  author: DesignAuthor,
): Pick<DesignScreen, 'status' | 'approvedVersion'> | null {
  if (author._tag === 'user')
    return {
      status,
      approvedVersion: status === 'approved' || status === 'implemented' ? screen.version : screen.approvedVersion,
    }
  if (status === 'approved') return null
  if (status === 'implemented' && (screen.status !== 'approved' || designScreenChanged(screen))) return null
  return { status, approvedVersion: screen.approvedVersion }
}

/** The user approved the size too, so an agent that changes it sends the screen back to review. */
export const resizedScreenStatus = (screen: StatusFacts, author: DesignAuthor): DesignScreenStatus =>
  author._tag === 'agent' && (screen.status === 'approved' || screen.status === 'implemented')
    ? 'review'
    : screen.status
