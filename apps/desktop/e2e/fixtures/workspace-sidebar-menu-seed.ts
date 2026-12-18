import { join } from 'node:path'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { createTaskCommandSchema, registerProjectCommandSchema } from '@watchtower/shared/schemas/workspace-store'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Schema from 'effect/Schema'

export const SIDEBAR_MENU_CHATS = [
  { id: 'menu-task-plan', title: 'Plan the sidebar menu' },
  { id: 'menu-task-review', title: 'Review the menu copy' },
] as const

/** Two idle chats in one Project, written before Electron starts its own worker. */
export async function seedSidebarMenu(profile: string, checkoutPath: string) {
  const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename: join(profile, 'workspace.db') }))
  const at = '2026-11-20T12:00:00Z'
  try {
    const store = await runtime.runPromise(WorkspaceStore)
    await runtime.runPromise(
      store.registerProject(
        Schema.decodeUnknownSync(registerProjectCommandSchema)({
          project: {
            id: 'menu-project',
            name: 'Menu fixture',
            repositoryIdentity: 'fixture:menu',
            createdAt: at,
            updatedAt: at,
          },
          mainCheckout: { id: 'menu-checkout', kind: 'main', path: checkoutPath, createdAt: at },
        }),
      ),
    )
    for (const [index, chat] of SIDEBAR_MENU_CHATS.entries()) {
      await runtime.runPromise(
        store.createTask(
          Schema.decodeUnknownSync(createTaskCommandSchema)({
            task: { id: chat.id, projectId: 'menu-project', title: chat.title, description: '', createdAt: at },
            conversation: { id: `menu-conversation-${index}`, createdAt: at },
          }),
        ),
      )
    }
  } finally {
    await runtime.dispose()
  }
}
