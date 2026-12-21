import { useEffect, useRef, useState } from 'react'

import { settleWhileLive } from '../settle-while-live.js'
import { type CsvMethods, type CsvPage, csvWorkerContracts } from './csv-preview-protocol.js'
import { usePreviewWorker } from './file-previews/use-preview-worker.js'

function createCsvWorker(): Worker {
  return new Worker(new URL('./csv-preview.worker.ts', import.meta.url), { type: 'module' })
}

interface CsvResult {
  readonly content: string
  readonly page?: CsvPage
  readonly error?: string
}

/** Parses delimited `content` in the CSV worker and pages through it. Stale responses never land. */
export function useCsvTablePreview(content: string, delimiter: ',' | '\t') {
  const worker = usePreviewWorker<CsvMethods>(createCsvWorker, csvWorkerContracts)
  const { call } = worker
  const [result, setResult] = useState<CsvResult | null>(null)
  const lifetime = useRef<AbortController | null>(null)
  const pageRequest = useRef<AbortController | null>(null)
  const current = result?.content === content ? result : null

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    settleWhileLive(
      call('parse', { content, delimiter }, { key: 'document', signal: controller.signal }),
      () => !controller.signal.aborted,
      response => setResult({ content, page: response }),
      cause => setResult({ content, error: cause instanceof Error ? cause.message : 'The table could not be parsed.' }),
    )
    return () => {
      controller.abort()
      pageRequest.current?.abort()
    }
  }, [call, content, delimiter])

  function showPage(offset: number): void {
    const owner = lifetime.current
    if (!owner || owner.signal.aborted) return
    pageRequest.current?.abort()
    const controller = new AbortController()
    pageRequest.current = controller
    const signal = AbortSignal.any([owner.signal, controller.signal])
    void call('page', { offset }, { key: 'table-page', signal, timeoutMs: 10_000 })
      .then(response => {
        if (!signal.aborted) setResult({ content, page: response })
      })
      .catch(cause => {
        if (!signal.aborted)
          setResult({ content, error: cause instanceof Error ? cause.message : 'The table page could not be loaded.' })
      })
  }

  return { page: current?.page, error: current?.error, workerError: worker.error, showPage }
}
