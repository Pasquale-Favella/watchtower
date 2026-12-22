// Some agents (Pi, and others for injected turns) write `content` as a plain string, which would
// throw in `.filter` and lose the history being parsed.
export function normalizeContentBlocks<T extends { type?: string; text?: string }>(
  content: T[] | string | null | undefined,
): T[] {
  if (Array.isArray(content)) {
    // Null or primitive elements would throw when callers read `.type`; the common clean array is
    // returned without a copy.
    const isBlock = (b: T): boolean => b != null && typeof b === 'object'
    return content.every(isBlock) ? content : content.filter(isBlock)
  }
  if (typeof content === 'string') return [{ type: 'text', text: content } as T]
  return []
}
