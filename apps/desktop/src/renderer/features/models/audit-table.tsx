import type { AuditRow } from '@watchtower/shared/schemas/models'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/renderer/components/ui/table'
import type { PricingRowActions } from '@/renderer/features/models/models-table'
import { AliasLines, ModelDot, MUT_CELL, NUM_CELL, OverrideLine, TH } from '@/renderer/features/models/table-parts'
import { formatCompact, isAuditEstimated } from '@/renderer/platform/lib/models'
import { withOccurrenceKeys } from '@/renderer/platform/lib/occurrence-keys'
import { useCurrencyFormatter } from '@/renderer/platform/lib/use-currency-formatter'
import { cn } from '@/renderer/platform/lib/utils'

export function AuditTable({ rows, actions }: { rows: AuditRow[]; actions: PricingRowActions }) {
  const { formatUsd } = useCurrencyFormatter()
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={TH}>Model</TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Calls
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Input
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Output
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Reasoning
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Norm out
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Cache wr
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">
            Cache rd
          </TableHead>
          <TableHead className="text-muted-foreground text-right text-[10.5px] tracking-wide uppercase">Cost</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {withOccurrenceKeys(rows, row => `${row.provider}-${row.model}`).map(({ key, item: row }) => {
          const estimated = isAuditEstimated(row)
          return (
            <TableRow key={key}>
              <TableCell className="text-foreground text-[12px] font-medium">
                <span className="flex items-center gap-2">
                  <ModelDot model={row.modelDisplayName || row.model} />
                  <span className="flex min-w-0 flex-col">
                    <span className="min-w-0 truncate" title={row.model}>
                      {row.modelDisplayName}
                    </span>
                    {row.aliasOf ? (
                      <AliasLines
                        target={row.aliasOf}
                        sources={[row.model]}
                        onEdit={source => actions.onEditAlias({ provider: row.provider, model: source }, row.aliasOf!)}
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
                            model: row.aliasOf ?? row.model,
                            modelDisplayName: row.aliasOf ?? row.modelDisplayName,
                            inputPricePerMillion: row.override!.inputPricePerMillion,
                            outputPricePerMillion: row.override!.outputPricePerMillion,
                          })
                        }
                        onRemove={() => actions.onRemoveOverride(row.aliasOf ?? row.model)}
                      />
                    ) : null}
                  </span>
                </span>
              </TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>{row.calls.toLocaleString('en-US')}</TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>{formatCompact(row.raw.inputTokens)}</TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>{formatCompact(row.raw.outputTokens)}</TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>{formatCompact(row.raw.reasoningTokens)}</TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>{formatCompact(row.displayed.outputTokens)}</TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>
                {formatCompact(row.displayed.cacheWriteTokens)}
              </TableCell>
              <TableCell className={cn(MUT_CELL, 'text-[11px]')}>
                {formatCompact(row.displayed.cacheReadTokens)}
              </TableCell>
              <TableCell className={cn(NUM_CELL, 'text-foreground text-[11.5px]')}>
                {formatUsd(row.attributedCostUSD)}
                {estimated && (
                  <span
                    className="text-warning ml-1 text-[9px] font-normal uppercase"
                    title="Cost is estimated (no live pricing or derived rate)"
                  >
                    {' '}
                    est
                  </span>
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
