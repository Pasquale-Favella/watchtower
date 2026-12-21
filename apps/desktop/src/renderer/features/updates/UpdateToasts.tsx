import { useHarnessUpdateToast, useUpdateRestartToast } from '@/renderer/features/updates/use-update-toasts'

/**
 * Raises the update notices as toasts: Harness update progress and results, and the restart countdown after
 * "Update everything". Renders nothing itself; mount it once per window that shows the sidebar Update button.
 */
export function UpdateToasts(): null {
  useHarnessUpdateToast()
  useUpdateRestartToast()
  return null
}
