import type { AgentRunId } from '@watchtower/shared/schemas/workspace'

/** Part of the storage format: a queued message finds the Run it started by it. */
export const queuedRunId = (commandId: string) => `queued-run:${commandId}` as AgentRunId
