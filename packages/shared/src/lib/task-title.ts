const TITLE_MAX = 100

const LINK = /\[((?:\\.|[^\]\\\n])*)\]\([^)\s]*\)/g
const unescapeLabel = (label: string) => label.replace(/\\(.)/g, '$1').trim()

/**
 * A title shows a reference by its label: a Markdown link (a chat, a pull request, a file or an attachment) becomes
 * its label, so cutting the title to length can never leave half a link behind.
 */
export function plainTitleText(text: string): string {
  return text
    .replace(LINK, (_, label: string) => unescapeLabel(label))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * A stored title that an earlier rule cut to `cutAt` characters, possibly in the middle of a link: complete links show
 * their labels, and only a title that reached the cut has its unfinished link at the end reduced to its label. Used
 * once, to repair existing titles.
 */
export function repairCutTitle(title: string, cutAt: number): string {
  const cut = Array.from(title).length >= cutAt
  return plainTitleText(
    cut
      ? title
          .replace(/\[((?:\\.|[^\]\\\n])*)\]\([^)\s]*$/, (_, label: string) => unescapeLabel(label))
          .replace(/\[((?:\\.|[^\]\\\n])*)$/, (_, label: string) => unescapeLabel(label))
      : title,
  )
}

/**
 * The Task title a prompt seeds: its first line with references shown by their labels, at most 100 characters, or
 * `New Task` when the prompt is blank.
 */
export function taskTitleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/, 1)[0] ?? ''
  return Array.from(plainTitleText(firstLine)).slice(0, TITLE_MAX).join('').trim() || 'New Task'
}
