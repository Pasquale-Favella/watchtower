import type { ModelReportRow } from '@watchtower/shared/schemas/models'
import { useMemo } from 'react'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/renderer/components/ui/table'
import {
  AddAliasButton,
  AliasLines,
  cellClass,
  MetricCells,
  MetricHeaders,
  ModelDot,
  MUT_CELL,
  NUM_CELL,
  OverrideLine,
} from '@/renderer/features/models/table-parts'
import {
  categoryLabel,
  groupTaskRows,
  isUnpriced,
  type ModelTaskGroup,
  providerTitle,
  sumGroup,
} from '@/renderer/platform/lib/models'
import { withOccurrenceKeys } from '@/renderer/platform/lib/occurrence-keys'
import { useCurrencyFormatter } from '@/renderer/platform/lib/use-currency-formatter'
import { cn } from '@/renderer/platform/lib/utils'

/** Row-level pricing management: retarget/remove an alias per raw source,
 * edit/remove the Price override on the effective model. */
export interface PricingRowActions {
  onEditAlias: (source: { provider: string; model: string }, currentTarget: string) => void
  onRemoveAlias: (sourceModel: string) => void
  onEditOverride: (target: {
    provider: string
    model: string
    modelDisplayName: string
    inputPricePerMillion: number
    outputPricePerMillion: number
  }) => void
  onRemoveOverride: (model: string) => void
}

function PricingLines({ row, actions }: { row: ModelReportRow; actions: PricingRowActions }) {
  return (
    <>
      {row.sourceModels?.length ? (
        <AliasLines
          target={row.model}
          sources={row.sourceModels}
          onEdit={source => actions.onEditAlias({ provider: row.provider, model: source }, row.model)}
          onRemove={actions.onRemoveAlias}
        />
      ) : null}
      {row.override ? (
        <OverrideLine
          inputPricePerMillion={row.override.inputPricePerMillion}
          outputPricePerMillion={row.override.outputPricePerMillion}
          onEdit={() =>
            actions.onEditOverride({
              provider: row.provider,
              model: row.model,
              modelDisplayName: row.modelDisplayName,
              inputPricePerMillion: row.override!.inputPricePerMillion,
              outputPricePerMillion: row.override!.outputPricePerMillion,
            })
          }
          onRemove={() => actions.onRemoveOverride(row.model)}
        />
      ) : null}
    </>
  )
}

export function ModelsTable({
  rows,
  onAddAlias,
  actions,
}: {
  rows: ModelReportRow[]
  onAddAlias: (row: ModelReportRow) => void
  actions: PricingRowActions
}) {
  return (
    <Table>
      <TableHeader>
        <MetricHeaders firstLabel="Model" />
      </TableHeader>
      <TableBody>
        {withOccurrenceKeys(rows, row => `${row.provider}-${row.model}`).map(({ key, item: row }) => {
          const unpriced = isUnpriced(row)
          return (
            <TableRow key={key}>
              <TableCell className={cn('text-foreground text-[12px] font-medium', cellClass(row))}>
                <span className="flex items-center gap-2">
                  <ModelDot model={row.modelDisplayName || row.model} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate" title={row.model}>
                      {row.modelDisplayName}
                    </span>
                    <span className="text-muted-foreground truncate text-[9.5px] font-normal">
                      {providerTitle(row.provider)}
                    </span>
                    <PricingLines row={row} actions={actions} />
                  </span>
                  {unpriced && <AddAliasButton onClick={() => onAddAlias(row)} />}
                </span>
              </TableCell>
              <MetricCells row={row} />
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

export function ModelsByTaskTable({
  rows,
  onAddAlias,
  actions,
}: {
  rows: ModelReportRow[]
  onAddAlias: (row: ModelReportRow) => void
  actions: PricingRowActions
}) {
  const groups = useMemo(() => groupTaskRows(rows), [rows])

  return (
    <Table>
      <TableHeader>
        <MetricHeaders firstLabel="Task" />
      </TableHeader>
      {groups.map(group => (
        <ModelsByTaskGroup
          key={`${group.provider}-${group.model}`}
          group={group}
          onAddAlias={onAddAlias}
          actions={actions}
        />
      ))}
    </Table>
  )
}

function ModelsByTaskGroup({
  group,
  onAddAlias,
  actions,
}: {
  group: ModelTaskGroup
  onAddAlias: (row: ModelReportRow) => void
  actions: PricingRowActions
}) {
  const { formatUsd } = useCurrencyFormatter()
  const lead = group.rows[0]!
  const total = sumGroup(group)
  const unpriced = isUnpriced(total)

  return (
    <TableBody>
      <TableRow className="bg-muted/30 hover:bg-muted/30">
        <TableCell className="text-foreground text-[12px] font-medium">
          <span className="flex items-center gap-2">
            <ModelDot model={lead.modelDisplayName || lead.model} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{lead.modelDisplayName}</span>
              <span className="text-muted-foreground truncate text-[9.5px] font-normal">
                {providerTitle(lead.provider)}
              </span>
              <PricingLines row={lead} actions={actions} />
            </span>
            {unpriced && <AddAliasButton onClick={() => onAddAlias(lead)} />}
          </span>
        </TableCell>
        <TableCell className={cn(MUT_CELL, 'text-[11px]', unpriced && 'opacity-50')}>
          {total.calls.toLocaleString('en-US')}
        </TableCell>
        <TableCell aria-label="No aggregate input" />
        <TableCell aria-label="No aggregate output" />
        <TableCell aria-label="No aggregate cache read" />
        <TableCell
          className={cn(NUM_CELL, 'text-[11.5px]', unpriced ? 'text-muted-foreground opacity-50' : 'text-foreground')}
        >
          {unpriced ? '—' : formatUsd(total.costUSD)}
        </TableCell>
        <TableCell
          className={cn(
            'text-right font-mono text-[11.5px] tabular-nums',
            total.savingsUSD > 0 ? 'text-success' : 'text-muted-foreground',
            unpriced && 'opacity-50',
          )}
        >
          {unpriced ? '—' : total.savingsUSD > 0 ? formatUsd(total.savingsUSD) : formatUsd(0)}
        </TableCell>
      </TableRow>
      {withOccurrenceKeys(group.rows, row => row.category ?? 'all').map(({ key, item: row }) => (
        <TableRow key={key}>
          <TableCell className={cn('text-muted-foreground text-[11.5px]', cellClass(row))}>
            {categoryLabel(row.category)}
          </TableCell>
          <MetricCells row={row} />
        </TableRow>
      ))}
    </TableBody>
  )
}
