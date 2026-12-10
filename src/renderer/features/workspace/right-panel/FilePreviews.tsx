import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus, Scan, Shapes } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { Streamdown } from 'streamdown'

import { Markdown } from '@/renderer/components/markdown/Markdown'
import { markdownRehypePlugins } from '@/renderer/components/markdown/markdown-rehype.js'
import {
  isEmbeddedMarkdownImage,
  isExternalMarkdownUrl,
  markdownUrlTransform,
} from '@/renderer/components/markdown/markdown-url.js'
import { MarkdownImage, MarkdownLink } from '@/renderer/components/markdown/MarkdownMedia.js'
import {
  type MarkdownNavigation,
  MarkdownNavigationContext,
} from '@/renderer/components/markdown/MarkdownNavigation.js'
import { LoadingRegion, SkeletonRows } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/renderer/components/ui/dialog'
import { Skeleton } from '@/renderer/components/ui/skeleton'

import { WorkspaceImageAnnotation, type WorkspaceImageContext } from '../panel-host/WorkspaceImageAnnotation.js'
import { CSV_COLUMN_LIMIT, CSV_PAGE_SIZE, type CsvPage } from './csv-preview-protocol.js'
import { renderedFileKind } from './file-preview-kind.js'
import { resolvePreviewReference } from './file-preview-reference.js'
import { TableWithCellTooltips } from './file-previews/TableWithCellTooltips.js'
import { InspectionNotice } from './inspection-ui.js'
import { type Numbered, numbered } from './numbered-items.js'
import { useCsvTablePreview } from './use-csv-table-preview.js'
import { useImagePreviewViewport } from './use-image-preview-viewport.js'

export function RenderedTextPreview({
  path,
  content,
  onChange,
  onOpenFile,
  loadImage,
}: {
  readonly path: string
  readonly content: string
  readonly onChange?: ((content: string) => void) | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly loadImage?: ((path: string) => Promise<string | null>) | undefined
}): React.JSX.Element {
  const navigation = useMemo<MarkdownNavigation>(() => ({ openFile: onOpenFile, loadImage }), [onOpenFile, loadImage])
  const kind = renderedFileKind(path)
  if (kind === 'table') return <TablePreview content={content} delimiter={/\.tsv$/i.test(path) ? '\t' : ','} />
  if (kind === 'mermaid')
    return (
      <div className="min-h-0 flex-1 overflow-auto p-3">
        <Markdown>{`\`\`\`mermaid\n${content}\n\`\`\``}</Markdown>
      </div>
    )
  if (kind === 'html' || kind === 'svg')
    return (
      <iframe
        title={`Preview ${path}`}
        sandbox=""
        className="min-h-0 w-full flex-1 bg-white"
        srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">${content}`}
      />
    )
  return (
    <MarkdownNavigationContext value={navigation}>
      <div className="watchtower-markdown typeset min-h-0 flex-1 overflow-auto px-4 py-3 text-sm">
        <Streamdown
          mode="static"
          skipHtml
          lineNumbers={false}
          rehypePlugins={markdownRehypePlugins}
          urlTransform={(value, key, node) => {
            if (isExternalMarkdownUrl(value) || value.startsWith('#') || isEmbeddedMarkdownImage(value))
              return markdownUrlTransform(value, key, node)
            const resolved = resolvePreviewReference(path, value)
            return resolved ? markdownUrlTransform(resolved, key, node) : undefined
          }}
          components={{
            a: MarkdownLink,
            img: MarkdownImage,
            input: props => <input {...props} disabled={!onChange} onChange={() => {}} />,
            li: ({ node, children, ...props }) => (
              <li
                {...props}
                onChange={event => {
                  if (!onChange || !(event.target instanceof HTMLInputElement) || event.target.type !== 'checkbox')
                    return
                  if (event.target.closest('li') !== event.currentTarget) return
                  const offset = node?.position?.start.offset
                  if (offset === undefined) return
                  const match = /^(?:[-+*]|\d+[.)])\s+\[([ xX])\]/.exec(content.slice(offset))
                  if (!match) return
                  const marker = offset + match[0].lastIndexOf('[') + 1
                  onChange(`${content.slice(0, marker)}${event.target.checked ? 'x' : ' '}${content.slice(marker + 1)}`)
                }}
              >
                {children}
              </li>
            ),
          }}
        >
          {content}
        </Streamdown>
      </div>
    </MarkdownNavigationContext>
  )
}

/** Each row of the page with its 1-based number in the whole table, which is also its identity. */
function numberedRows(page: CsvPage): readonly {
  readonly number: number
  readonly cells: readonly Numbered<string>[]
}[] {
  return numbered(page.rows, page.offset + 1).map(({ number, value }) => ({ number, cells: numbered(value) }))
}

function TablePreview({
  content,
  delimiter,
}: {
  readonly content: string
  readonly delimiter: ',' | '\t'
}): React.JSX.Element {
  const table = useCsvTablePreview(content, delimiter)
  const { page, showPage } = table

  if (table.error || table.workerError)
    return <InspectionNotice tone="error">{table.error ?? table.workerError}</InspectionNotice>
  if (!page)
    return (
      <LoadingRegion label="Loading table…" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-2">
          <Skeleton className="mr-auto h-3 w-28" />
          <Skeleton className="size-5 rounded-md" />
          <Skeleton className="size-5 rounded-md" />
        </div>
        <SkeletonRows rows={12} className="px-3" />
      </LoadingRegion>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border text-muted-foreground flex h-9 shrink-0 items-center gap-2 border-b px-2 text-xs">
        <span className="mr-auto tabular-nums">
          {page.total.toLocaleString()} rows · {page.columns.toLocaleString()} columns
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Previous table rows"
          disabled={page.offset === 0}
          onClick={() => showPage(Math.max(0, page.offset - CSV_PAGE_SIZE))}
        >
          <ChevronLeft />
        </Button>
        <span className="tabular-nums">
          {Math.min(page.total, page.offset + 1)}–{Math.min(page.total, page.offset + CSV_PAGE_SIZE)}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Next table rows"
          disabled={page.offset + CSV_PAGE_SIZE >= page.total}
          onClick={() => showPage(page.offset + CSV_PAGE_SIZE)}
        >
          <ChevronRight />
        </Button>
      </div>
      {page.columns > CSV_COLUMN_LIMIT && (
        <InspectionNotice>
          Showing the first {CSV_COLUMN_LIMIT} columns. Use Source to view all columns.
        </InspectionNotice>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <TableWithCellTooltips key={page.offset} className="w-full border-collapse text-left font-mono text-xs">
          <thead className="bg-background sticky top-0">
            <tr>
              <th className="border-border border px-2 py-1">#</th>
              {numbered(page.headers).map(({ number, value }) => (
                <th key={number} className="border-border max-w-80 truncate border px-2 py-1">
                  {value}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {numberedRows(page).map(({ number, cells }) => (
              <tr key={number}>
                <td className="text-muted-foreground border-border border px-2 py-1">{number}</td>
                {cells.map(({ number: column, value }) => (
                  <td key={column} data-cell-preview className="border-border max-w-80 truncate border px-2 py-1">
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </TableWithCellTooltips>
      </div>
    </div>
  )
}

export function ImageFilePreview({
  path,
  dataUrl,
  onAddImage,
}: {
  readonly path: string
  readonly dataUrl: string
  readonly onAddImage?: ((image: WorkspaceImageContext) => Promise<void>) | undefined
}): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [annotate, setAnnotate] = useState(false)
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState<number | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const viewport = useImagePreviewViewport(root)
  const fit = natural.width
    ? Math.min(1, Math.max(1, viewport.width - 32) / natural.width, Math.max(1, viewport.height - 32) / natural.height)
    : 1
  const scale = zoom ?? fit
  if (failed) return <InspectionNotice tone="error">The image could not be decoded.</InspectionNotice>
  return (
    <>
      <div className="border-border text-muted-foreground flex h-9 shrink-0 items-center gap-1 border-b px-2 text-xs">
        <span className="mr-auto tabular-nums">
          {natural.width ? `${natural.width} × ${natural.height}` : 'Loading image…'}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Zoom out"
          onClick={() => setZoom(Math.max(0.05, scale / 1.25))}
        >
          <Minus />
        </Button>
        <span className="w-12 text-center tabular-nums">{Math.round(scale * 100)}%</span>
        <Button variant="ghost" size="icon-xs" aria-label="Zoom in" onClick={() => setZoom(Math.min(8, scale * 1.25))}>
          <Plus />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Fit image" onClick={() => setZoom(null)}>
          <Scan />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Expand image" onClick={() => setExpanded(true)}>
          <Maximize2 />
        </Button>
        {onAddImage && (
          <Button variant="ghost" size="icon-xs" aria-label="Annotate image" onClick={() => setAnnotate(true)}>
            <Shapes />
          </Button>
        )}
      </div>
      <div ref={root} className="min-h-0 flex-1 overflow-auto">
        <div
          className="flex min-h-full min-w-full items-center justify-center p-4"
          style={natural.width ? { width: natural.width * scale + 32, height: natural.height * scale + 32 } : undefined}
        >
          <img
            src={dataUrl}
            alt={path}
            draggable={false}
            className="max-w-none"
            style={
              natural.width ? { width: natural.width * scale, height: natural.height * scale } : { maxWidth: '100%' }
            }
            onLoad={event =>
              setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
            }
            onError={() => setFailed(true)}
          />
        </div>
      </div>
      {expanded && (
        <Dialog open onOpenChange={setExpanded}>
          <DialogContent className="max-h-[94vh] sm:max-w-[94vw]">
            <DialogTitle>{path}</DialogTitle>
            <img src={dataUrl} alt={path} className="max-h-[80vh] max-w-full object-contain" />
          </DialogContent>
        </Dialog>
      )}
      {annotate && onAddImage && (
        <WorkspaceImageAnnotation
          image={{ dataUrl, text: `Review image @${path}` }}
          onClose={() => setAnnotate(false)}
          onAdd={onAddImage}
        />
      )}
    </>
  )
}

export function MediaFilePreview({
  path,
  dataUrl,
}: {
  readonly path: string
  readonly dataUrl: string
}): React.JSX.Element {
  if (dataUrl.startsWith('data:video/'))
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <video controls src={dataUrl} aria-label={path} className="max-h-full max-w-full" />
      </div>
    )
  if (dataUrl.startsWith('data:audio/'))
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <audio controls src={dataUrl} aria-label={path} className="w-full" />
      </div>
    )
  if (dataUrl.startsWith('data:application/pdf'))
    return <iframe src={dataUrl} title={path} className="min-h-0 w-full flex-1 border-0" />
  if (dataUrl.startsWith('data:font/'))
    return (
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <style>{`@font-face { font-family: 'workspace-font-preview'; src: url('${dataUrl}'); }`}</style>
        <p className="mb-4 text-xs">{path}</p>
        {[16, 24, 36, 48, 72].map(size => (
          <p key={size} style={{ fontFamily: 'workspace-font-preview', fontSize: size }} className="mb-4 break-words">
            The quick brown fox jumps over the lazy dog. 0123456789
          </p>
        ))}
      </div>
    )
  return <InspectionNotice>Binary file. Download it or open it in an editor to view it.</InspectionNotice>
}
