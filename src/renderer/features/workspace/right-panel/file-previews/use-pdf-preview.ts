import { getDocument, type PDFDocumentProxy, type RenderTask, TextLayer } from 'pdfjs-dist'
import { type RefObject, useEffect, useEffectEvent, useState } from 'react'

import { pdfPreviewSize } from './pdf-preview-model.js'
import { readPreviewFile } from './read-preview-file.js'

/**
 * Reads `source` and opens it with pdf.js. Results are dropped once `signal` aborts; the returned
 * function destroys the loading task.
 */
function loadPdfDocument(
  source: string,
  wasmUrl: string | undefined,
  signal: AbortSignal,
  onDocument: (document: PDFDocumentProxy) => void,
  onError: (message: string) => void,
): () => void {
  let loading: ReturnType<typeof getDocument> | undefined
  readPreviewFile(source, signal).then(
    bytes => {
      if (signal.aborted) return
      loading = getDocument({
        data: new Uint8Array(bytes),
        wasmUrl,
        useSystemFonts: true,
        disableFontFace: false,
      })
      loading.promise.then(
        value => {
          if (!signal.aborted) onDocument(value)
        },
        cause => {
          if (!signal.aborted) onError(cause instanceof Error ? cause.message : 'Could not open PDF.')
        },
      )
    },
    cause => {
      if (!signal.aborted) onError(cause instanceof Error ? cause.message : 'Could not read PDF.')
    },
  )
  return () => {
    void loading?.destroy()
  }
}

/** Invalidates every search that is still walking the document. */
function invalidateSearches(searchGeneration: RefObject<number>): void {
  searchGeneration.current++
}

/** Opens the PDF at `source` for as long as the preview shows it; teardown also cancels running searches. */
export function usePdfDocument(
  source: string,
  wasmUrl: string | undefined,
  searchGeneration: RefObject<number>,
  onOpen: (document: PDFDocumentProxy) => void,
  onError: (message: string) => void,
): void {
  const opened = useEffectEvent(onOpen)
  const failed = useEffectEvent(onError)
  useEffect(() => {
    const controller = new AbortController()
    const destroy = loadPdfDocument(
      source,
      wasmUrl,
      controller.signal,
      document => opened(document),
      message => failed(message),
    )
    return () => {
      controller.abort()
      invalidateSearches(searchGeneration)
      destroy()
    }
  }, [source, wasmUrl, searchGeneration])
}

/** The rendered width of `root`, 640 until the first measurement. */
export function usePdfViewportWidth(root: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(640)
  useEffect(() => {
    if (!root.current) return
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 640))
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [root])
  return width
}

interface PdfPageTarget {
  readonly canvas: HTMLCanvasElement
  readonly textContainer: RefObject<HTMLDivElement | null>
}

/** Draws one page and its text layer; the returned function cancels both and drops late failures. */
function renderPdfPage(
  document: PDFDocumentProxy,
  pageNumber: number,
  width: number,
  zoom: number | null,
  target: PdfPageTarget,
  onError: (message: string) => void,
): () => void {
  const canvas = target.canvas
  let active = true
  let render: RenderTask | undefined
  let text: TextLayer | undefined
  document
    .getPage(pageNumber)
    .then(page => {
      if (!active) return
      const original = page.getViewport({ scale: 1 })
      const size = pdfPreviewSize(original.width, original.height, width, zoom, window.devicePixelRatio)
      const viewport = page.getViewport({ scale: size.scale })
      const ratio = size.ratio
      canvas.width = size.pixelWidth
      canvas.height = size.pixelHeight
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      if (canvas.parentElement) {
        canvas.parentElement.style.width = `${viewport.width}px`
        canvas.parentElement.style.height = `${viewport.height}px`
        canvas.parentElement.style.setProperty('--scale-factor', String(viewport.scale))
        canvas.parentElement.style.setProperty('--total-scale-factor', String(viewport.scale))
      }
      const context = canvas.getContext('2d')
      if (!context) throw new Error('PDF canvas is unavailable.')
      render = page.render({
        canvas,
        canvasContext: context,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
      })
      render.promise.catch(cause => {
        if (active && cause?.name !== 'RenderingCancelledException') onError('Could not render this PDF page.')
      })
      const container = target.textContainer.current
      if (container) {
        container.replaceChildren()
        text = new TextLayer({ textContentSource: page.streamTextContent(), container, viewport })
        text.render().catch(() => {
          /* A failed text layer leaves the rendered page available. */
        })
      }
    })
    .catch(cause => {
      if (active) onError(cause instanceof Error ? cause.message : 'Could not render this PDF page.')
    })
  return () => {
    active = false
    render?.cancel()
    text?.cancel()
  }
}

/** Renders the current page into `canvas` and its text layer, again whenever the page, width or zoom changes. */
export function usePdfPageRender(
  document: PDFDocumentProxy | null,
  pageNumber: number,
  width: number,
  zoom: number | null,
  canvas: RefObject<HTMLCanvasElement | null>,
  textContainer: RefObject<HTMLDivElement | null>,
  onError: (message: string) => void,
): void {
  const failed = useEffectEvent(onError)
  useEffect(() => {
    if (!document || !canvas.current) return
    return renderPdfPage(document, pageNumber, width, zoom, { canvas: canvas.current, textContainer }, message =>
      failed(message),
    )
  }, [document, pageNumber, width, zoom, canvas, textContainer])
}
