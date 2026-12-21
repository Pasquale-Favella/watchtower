/** The message a failed command shows: the cause's own message, else what the caller says went wrong. */
export function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback
}
