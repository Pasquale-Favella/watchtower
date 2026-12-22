import type { SankeyLinkData, SankeyNodeData, SpendRow } from '@watchtower/shared/schemas/renderer'
import type { SpendDayEntry, SpendFlow } from '@watchtower/shared/schemas/spend'
export type { SankeyLinkData, SankeyNodeData, SpendRow }

/** "all" or empty becomes "All models"; other tokens are title-cased. */
export function providerLabel(provider: string): string {
  if (provider === 'all' || provider === '') return 'All models'
  return provider
    .split(/[-\s]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

/** Local noon keeps the calendar day of a date-only key in every time zone. */
export function formatDayLabel(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  if (!year || !month || !day) return '—'
  return new Date(year, month - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** `series` is ordered by total cost descending, ties by name, for both bars and legend. */
export function stackedRows(days: SpendDayEntry[]): { rows: SpendRow[]; series: string[] } {
  const totals = new Map<string, number>()
  for (const day of days) {
    for (const segment of day.segments) {
      totals.set(segment.name, (totals.get(segment.name) ?? 0) + segment.cost)
    }
  }
  const series = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name)
  const rows: SpendRow[] = days.map(day => {
    const row: SpendRow = { date: day.date }
    for (const segment of day.segments) row[segment.name] = segment.cost
    return row
  })
  return { rows, series }
}

export function sankeyData(flow: SpendFlow): { nodes: SankeyNodeData[]; links: SankeyLinkData[] } {
  const nodes: SankeyNodeData[] = [
    ...flow.models.map(node => ({ name: node.label, kind: 'model' as const })),
    ...flow.projects.map(node => ({ name: node.label, kind: 'project' as const })),
  ]
  const modelIndex = new Map(flow.models.map((node, index) => [node.id, index]))
  const projectIndex = new Map(flow.projects.map((node, index) => [node.id, flow.models.length + index]))
  const links: SankeyLinkData[] = []
  for (const link of flow.links) {
    const source = modelIndex.get(link.model)
    const target = projectIndex.get(link.project)
    if (source === undefined || target === undefined) continue
    links.push({ source, target, value: link.cost })
  }
  return { nodes, links }
}
