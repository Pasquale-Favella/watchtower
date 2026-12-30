import type { DirectorLesson } from '@watchtower/shared/schemas/director'
import { DIRECTOR_HABIT_MIN_CHATS, DIRECTOR_SUGGESTIONS_MAX } from '@watchtower/shared/schemas/director-learning'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'

import type { Rule } from './habits.js'

/** The older ones are still refused by `habitsWorthAsking`. */
const REJECTED_SHOWN = 100

function where({ scope }: Pick<Rule, 'scope'>): string {
  switch (scope._tag) {
    case 'everywhere':
      return 'everywhere'
    case 'project':
      return `project \`${scope.projectId}\``
    case 'chat':
      return 'one chat'
  }
}

export function directorLearnPrompt({
  messages,
  chats,
  projects,
  lessons,
  rejected,
}: {
  readonly messages: number
  readonly chats: number
  readonly projects: ReadonlyMap<ProjectId, string>
  readonly lessons: ReadonlyArray<DirectorLesson>
  readonly rejected: ReadonlyArray<Rule>
}): string {
  return [
    'Learn from what the user wrote in their chats. The user pressed Learn from my chats; this is not a message from them.',
    `Read all ${messages} messages, from ${chats} chats, with \`director_messages\`. Look for habits: what the user asks for, corrects or refuses again and again, and that you could follow when you answer a stopped chat for them.`,
    [
      `A habit is worth suggesting only when the user said it, in any words, in at least ${DIRECTOR_HABIT_MIN_CHATS} different chats.`,
      '- Write it as one short rule, in the language the user writes in, that an agent can follow without the chats.',
      '- Leave out one-off requests, facts about one piece of work, and text the user only pasted or sent as Watchtower wrote it, such as a log, a document or a finding with its fix.',
      '- Give `project` when it is about one project only.',
    ].join('\n'),
    `Projects:\n${[...projects].map(([id, name]) => `- ${JSON.stringify(name)}, id \`${id}\``).join('\n')}`,
    ...(lessons.length > 0
      ? [
          `Lessons the user already has. Do not suggest one again in other words: count it in \`alreadySaved\`. When a habit really changes or adds to one, suggest it with that id in \`similar\`.\n${lessons
            .map(lesson => `- \`${lesson.id}\` (${where(lesson)}${lesson.paused ? ', paused' : ''}) ${lesson.text}`)
            .join('\n')}`,
        ]
      : []),
    ...(rejected.length > 0
      ? [
          `Rules the user rejected. Never suggest one again, also not in other words: count it in \`alreadyRejected\`.\n${rejected
            .slice(0, REJECTED_SHOWN)
            .map(rule => `- (${where(rule)}) ${rule.text}`)
            .join('\n')}`,
        ]
      : []),
    `Then call \`director_suggest\` once, with at most ${DIRECTOR_SUGGESTIONS_MAX} habits, the surest first, or with none. The user approves each one before it becomes a lesson. End with one short sentence.`,
  ].join('\n\n')
}
