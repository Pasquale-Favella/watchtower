import { type DirectorLesson, type DirectorLessonId, lessonScopeCovers } from '@watchtower/shared/schemas/director'
import {
  DIRECTOR_HABIT_MIN_CHATS,
  DIRECTOR_QUOTE_MAX_CHARS,
  type DirectorLeftOut,
  type DirectorSuggestion,
  type DirectorUserMessage,
} from '@watchtower/shared/schemas/director-learning'

export type Rule = Pick<DirectorLesson, 'text' | 'scope'>

/** What Director says it found. Nothing in it is trusted before it is matched with the messages. */
export interface FoundHabit extends Rule {
  readonly messages: ReadonlyArray<number>
  readonly quote?: string | undefined
  readonly similarTo?: string | undefined
}

export type Habit = Omit<DirectorSuggestion, 'id' | 'createdAt'>

/** Above it two rules share most of their words, such as "Run the tests" and "Run the tests first". */
const SIMILAR_WORDS = 0.6

/** Keeps the signs that tell "C++" from "C#", and the vowel marks of scripts that write them apart. */
const words = (text: string): ReadonlyArray<string> =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}+#]+/u)
    .filter(word => word !== '')

const sameText = (left: string, right: string) => words(left).join(' ') === words(right).join(' ')

/** `rule` says what one of `rules` already says, wherever it would apply. */
export const alreadySaid = (rules: ReadonlyArray<Rule>, rule: Rule): boolean =>
  rules.some(known => sameText(known.text, rule.text) && lessonScopeCovers(known.scope, rule.scope))

function sharedWords(left: string, right: string): number {
  const [first, second] = [new Set(words(left)), new Set(words(right))]
  const shared = [...first].filter(word => second.has(word)).length
  const all = first.size + second.size - shared
  return all === 0 ? 0 : shared / all
}

function similarLesson(lessons: ReadonlyArray<DirectorLesson>, habit: FoundHabit): DirectorLessonId | undefined {
  const meeting = lessons.filter(
    ({ scope }) => lessonScopeCovers(scope, habit.scope) || lessonScopeCovers(habit.scope, scope),
  )
  const named = meeting.find(lesson => lesson.id === habit.similarTo)
  if (named) return named.id
  const [closest] = meeting
    .map(lesson => ({ id: lesson.id, shared: sharedWords(lesson.text, habit.text) }))
    .filter(({ shared }) => shared >= SIMILAR_WORDS)
    .sort((left, right) => right.shared - left.shared)
  return closest?.id
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

function quoteFrom(said: ReadonlyArray<DirectorUserMessage>, quote: string | undefined): Habit['quote'] | undefined {
  const wanted = quote === undefined ? '' : oneLine(quote)
  const exact = wanted === '' ? undefined : said.find(message => oneLine(message.text).includes(wanted))
  // Without the user's exact words, the shortest message is the easiest to recognise.
  const source = exact ?? [...said].sort((left, right) => left.text.length - right.text.length)[0]
  if (!source) return undefined
  const { projectId, taskId, conversationId, chatTitle } = source
  const text = (exact ? wanted : oneLine(source.text)).slice(0, DIRECTOR_QUOTE_MAX_CHARS).trim()
  return text === '' ? undefined : { text, projectId, taskId, conversationId, chatTitle }
}

/** Keeps the habits the messages prove and the user has not decided on yet. */
export function habitsWorthAsking(
  found: ReadonlyArray<FoundHabit>,
  known: {
    readonly messages: ReadonlyArray<DirectorUserMessage>
    readonly lessons: ReadonlyArray<DirectorLesson>
    readonly rejected: ReadonlyArray<Rule>
  },
): { readonly habits: ReadonlyArray<Habit>; readonly leftOut: DirectorLeftOut } {
  let habits: ReadonlyArray<Habit> = []
  const leftOut = { saved: 0, rejected: 0, unproven: 0 }
  for (const habit of found) {
    const { text, scope } = habit
    const said = known.messages.filter(
      message =>
        habit.messages.includes(message.id) && (scope._tag !== 'project' || scope.projectId === message.projectId),
    )
    const chats = new Set(said.map(message => message.taskId)).size
    const quote = quoteFrom(said, habit.quote)
    if (alreadySaid(known.lessons, habit)) leftOut.saved++
    else if (alreadySaid(known.rejected, habit)) leftOut.rejected++
    else if (chats < DIRECTOR_HABIT_MIN_CHATS || !quote) leftOut.unproven++
    else if (!alreadySaid(habits, habit)) {
      const similarTo = similarLesson(known.lessons, habit)
      const wider = { text, scope, chats, quote, ...(similarTo ? { similarTo } : {}) }
      const kept = habits.filter(narrower => !alreadySaid([wider], narrower))
      // It takes the place of the first rule it covers, because the surest come first.
      const place = habits.findIndex(narrower => alreadySaid([wider], narrower))
      habits = place === -1 ? [...habits, wider] : kept.toSpliced(place, 0, wider)
    }
  }
  return { habits, leftOut }
}
