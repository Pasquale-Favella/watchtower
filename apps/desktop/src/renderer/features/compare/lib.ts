import type { CompareFormatFn, CompareProject } from '@watchtower/shared/schemas/compare'

import { type ActiveCurrency, formatUsd } from '@/renderer/platform/lib/currency'
import { formatCompact, providerTitle } from '@/renderer/platform/lib/models'

/** ADR 0008 */
export function compareValue(value: number | null, fn: CompareFormatFn, currency: ActiveCurrency): string {
  if (value === null) return '—'
  switch (fn) {
    case 'cost':
      return formatUsd(value, currency)
    case 'percent':
      return `${value.toFixed(0)}%`
    case 'decimal':
      return value.toFixed(2)
    case 'compact':
      return formatCompact(value)
    case 'number':
      return Math.round(value).toLocaleString('en-US')
  }
}

const ORPHAN_KEY_PREFIX = 'orphan:'

export interface ProjectOption {
  /** Null offers every project together. */
  readonly project: CompareProject | null
  readonly label: string
  /** Tells apart projects that share a label. */
  readonly detail: string
}

const ALL_PROJECTS: ProjectOption = { project: null, label: 'All projects', detail: 'Every project in this range' }

export function projectOption(project: CompareProject | null): ProjectOption {
  if (project === null) return ALL_PROJECTS
  if (project.path === null && project.key.startsWith(ORPHAN_KEY_PREFIX)) {
    const provider = providerTitle(project.key.slice(ORPHAN_KEY_PREFIX.length))
    return { project, label: `Unknown project (${provider})`, detail: 'Sessions without a recorded folder' }
  }
  return { project, label: project.name, detail: project.path ?? project.key }
}

/** Keeps the selected project on offer in a scope where it has no sessions. */
export function projectOptions(projects: readonly CompareProject[], selected: CompareProject | null): ProjectOption[] {
  const missing = selected !== null && !projects.some(project => project.key === selected.key)
  return [null, ...(missing ? [selected] : []), ...projects].map(projectOption)
}

export function matchesProjectQuery(option: ProjectOption, query: string): boolean {
  const text = `${option.label} ${option.detail}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .every(token => text.includes(token))
}

export function insufficientModelsMessage(modelCount: number, project: CompareProject | null): string {
  if (project === null) return 'Need at least two models with usage in this range to compare.'
  const { label } = projectOption(project)
  return modelCount === 0
    ? `No usage for ${label} in this range.`
    : `Need at least two models with usage for ${label} in this range to compare.`
}
