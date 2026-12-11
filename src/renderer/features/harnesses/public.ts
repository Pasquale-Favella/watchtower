// Public surface of the harnesses feature: other features import it only through this file.

export { HarnessIcon } from './harness-icon'
export { harnessLifecycleHandler } from './harness-lifecycle'
export { type HarnessMaintenanceUpdateResult, updateHarnessEffect } from './harness-maintenance-atoms'
export {
  HARNESS_SETTINGS_REQUEST,
  type HarnessSettingsCommandResult,
  harnessSettingsQuery,
  updateHarnessSettings,
} from './harness-settings-atoms'
export {
  formatVersionLabel,
  HARNESS_DEFAULT_NAMES,
  HARNESS_TONE_LABELS,
  type HarnessEntry,
  type HarnessInstanceItem,
  type HarnessModelPreferences,
  type HarnessTone,
  instanceIconUrl,
  maskEmail,
  mergeHarnessEntries,
  mergeHarnessInstances,
  resolveSelectedInstanceId,
  sortHarnessInstances,
  splitAuthEmail,
  visibleHarnessInstances,
} from './harness-state'
export { HarnessStatusDot } from './harness-status'
export { statusLabel } from './harness-status-label'
export { useHarnessMaintenanceStore, useHarnessRowsStore, useHarnessSettingsStore } from './use-harness-stores'
