const TITLE_MAX = 100

const LINK = /\[((?:\\.|[^\]\\\n])*)\]\([^)\s]*\)/g
const unescapeLabel = (label: string) => label.replace(/\\(.)/g, '$1').trim()

/** Links become their labels, so cutting the title to length never leaves half a link. */
export function plainTitleText(text: string): string {
  return text
    .replace(LINK, (_, label: string) => unescapeLabel(label))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Repairs titles that an earlier rule cut to `cutAt` characters: only a title that reached the cut
 * can end in an unfinished link.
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

/** `New Task` when the prompt is blank. */
export function taskTitleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/, 1)[0] ?? ''
  return Array.from(plainTitleText(firstLine)).slice(0, TITLE_MAX).join('').trim() || 'New Task'
}
