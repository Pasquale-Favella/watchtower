import type { DirectorLearning } from '@watchtower/shared/schemas/director-learning'

type Reading = NonNullable<DirectorLearning['reading']>

const amount = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : 's'}`

export function leftOutText({ saved, rejected, unproven }: Reading['leftOut']): string | null {
  const parts = [
    ...(saved > 0 ? [`${saved} you already have`] : []),
    ...(rejected > 0 ? [`${rejected} you rejected before`] : []),
    ...(unproven > 0 ? [`${unproven} not said in two chats`] : []),
  ]
  return parts.length === 0 ? null : `Left out: ${parts.join(', ')}.`
}

export const readText = ({ chats, projects }: Reading): string =>
  `${amount(chats, 'chat')} in ${amount(projects, 'project')}`

export const suggestionsTitle = (count: number): string => `${amount(count, 'suggestion')} from your chats`
