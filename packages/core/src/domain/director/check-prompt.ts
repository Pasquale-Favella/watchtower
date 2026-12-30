import type { DirectorChatFacts, DirectorLesson, DirectorSettings } from '@watchtower/shared/schemas/director'

/** Chats one check may cover, so one Run stays short. The next check takes the rest. */
export const DIRECTOR_CHECK_MAX_CHATS = 5

export const lessonsForChat = (
  lessons: ReadonlyArray<DirectorLesson>,
  chat: Pick<DirectorChatFacts, 'taskId' | 'projectId'>,
): ReadonlyArray<DirectorLesson> =>
  lessons.filter(({ paused, scope }) => {
    if (paused) return false
    switch (scope._tag) {
      case 'everywhere':
        return true
      case 'project':
        return scope.projectId === chat.projectId
      case 'chat':
        return scope.taskId === chat.taskId
    }
  })

export interface DirectorCheckChat {
  readonly facts: DirectorChatFacts
  readonly projectName: string
}

export function directorCheckPrompt(
  chats: ReadonlyArray<DirectorCheckChat>,
  lessons: ReadonlyArray<DirectorLesson>,
  { instructions, mode }: Pick<DirectorSettings, 'instructions' | 'mode'>,
): string {
  const everywhere = lessons.filter(({ paused, scope }) => !paused && scope._tag === 'everywhere')
  const items = chats.map(({ facts, projectName }) => {
    const own = lessonsForChat(lessons, facts).filter(lesson => lesson.scope._tag !== 'everywhere')
    return [
      `- ${JSON.stringify(facts.title)} in ${JSON.stringify(projectName)}, chat id \`${facts.taskId}\`, last run ${facts.runStatus}`,
      ...own.map(lesson => `  - Lesson \`${lesson.id}\`: ${lesson.text}`),
    ].join('\n')
  })
  return [
    `Check ${chats.length === 1 ? 'this stopped chat' : `these ${chats.length} stopped chats`}. This is an automatic check, not a message from the user.`,
    items.join('\n'),
    `What the user lets you do:\n${instructions}`,
    ...(everywhere.length > 0
      ? [`Lessons that apply everywhere:\n${everywhere.map(lesson => `- \`${lesson.id}\` ${lesson.text}`).join('\n')}`]
      : []),
    mode === 'autonomous'
      ? 'You are in Autonomous: a `message` or `retry` goes to the chat at once, with nobody reading it first. When in doubt, choose `needsUser`.'
      : 'The user reads each `message` or `retry` in Review before it goes to the chat.',
    'Read each chat with `director_read`, then record exactly one outcome for it with `director_propose`. End with one short sentence.',
  ].join('\n\n')
}
