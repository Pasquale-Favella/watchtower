import { projectIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import {
  defaultWorkspaceNavigationState,
  mergeWorkspaceNavigation,
} from '@/renderer/features/workspace/navigation/workspace-navigation.js'

describe('workspace navigation persistence', () => {
  it('merges a changed selection without discarding other preferences', () => {
    expect(
      mergeWorkspaceNavigation(
        {
          ...defaultWorkspaceNavigationState,
          projectId: Schema.decodeUnknownSync(projectIdSchema)('project-1'),
          navigationCollapsed: true,
        },
        { taskId: Schema.decodeUnknownSync(taskIdSchema)('task-2') },
      ),
    ).toEqual({
      projectId: 'project-1',
      taskId: 'task-2',
      conversationId: null,
      navigationCollapsed: true,
    })
  })
})
