import type { AgentRequest } from '../schemas/execution.js'

/** What the tool says of itself, unless the prompt already says it. */
export function requestDescription({ prompt, tool }: AgentRequest): string | undefined {
  const description = tool?.description
  return description && !`\n${prompt}\n`.includes(`\n${description}\n`) ? description : undefined
}
