import { useHarnessUpdateToast, useUpdateRestartToast } from '@/renderer/features/updates/use-update-toasts'

/** Renders nothing; mount it once per window that shows the sidebar Update button. */
export function UpdateToasts(): null {
  useHarnessUpdateToast()
  useUpdateRestartToast()
  return null
}
