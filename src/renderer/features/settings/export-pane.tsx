import { Download } from 'lucide-react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Card } from '@/renderer/components/ui/card'
import { Separator } from '@/renderer/components/ui/separator'
import { PaneHeader } from '@/renderer/features/settings/pane-parts'
import { useSettingsExportStore } from '@/renderer/features/settings/use-settings-store'

export function ExportPane() {
  const { format, exporting, result, selectFormat, exportNow } = useSettingsExportStore()

  return (
    <div className="flex max-w-md flex-col gap-3">
      <PaneHeader title="Export" subtitle="Save your usage as CSV or JSON. Everything stays on your machine." />
      <Card className="px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-foreground text-[12.5px]">Format</span>
          <SegTabs
            aria-label="Format"
            options={[
              { value: 'csv', label: 'CSV' },
              { value: 'json', label: 'JSON' },
            ]}
            value={format}
            onChange={value => selectFormat(value as 'csv' | 'json')}
          />
        </div>
        <Separator className="my-3" />
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground text-[11px]">Files are written in the selected display currency.</span>
          <Button type="button" size="sm" disabled={exporting} onClick={() => exportNow(undefined)}>
            <Download className="size-3.5" />
            {exporting ? 'Exporting…' : 'Export'}
          </Button>
        </div>
        {result && (
          <p className={result.ok ? 'text-success mt-2 text-[11px]' : 'text-destructive mt-2 text-[11px]'}>
            {result.text}
          </p>
        )}
      </Card>
      <p className="text-muted-foreground text-[11px]">
        CSV packs one CSV per table (daily, activity, models, records, projects, sessions, tools, mcp, shell-commands —
        plus a README) into a single ZIP file you name in the save dialog. JSON writes one file (schema
        watchtower.export.v1).
      </p>
    </div>
  )
}
