import type { FileDiffMetadata } from '@pierre/diffs'
import type { DiffFile, FilePatch } from '@watchtower/shared/schemas/checkout-inspection'
import { useEffect, useMemo, useReducer, useState } from 'react'

import { settleWhileLive } from '../settle-while-live.js'
import {
  type CodeMethods,
  type CodeProcessingInput,
  type CodeProcessingResult,
  codeProcessingWorkerContracts,
  type CodeSearchFile,
  type CodeSearchOptions,
} from './code-processing-protocol.js'
import { reviewDiffMetadata } from './diff-review-model.js'
import { diffFileKey } from './diff-tree.js'
import { usePreviewWorker } from './file-previews/use-preview-worker.js'

interface CodeProcessingClient {
  readonly restart: () => void
  readonly request: (input: CodeProcessingInput, signal?: AbortSignal) => Promise<CodeProcessingResult>
}

export function useCodeProcessingClient(): CodeProcessingClient {
  const [generation, restart] = useReducer(value => value + 1, 0)
  const factory = useMemo(
    () => () =>
      new Worker(new URL('./code-processing.worker.ts', import.meta.url), {
        type: 'module',
        name: `watchtower-code-processing-${generation}`,
      }),
    [generation],
  )
  const worker = usePreviewWorker<CodeMethods>(factory, codeProcessingWorkerContracts)
  const call = worker.call
  return useMemo(
    () => ({
      restart,
      request: (input: CodeProcessingInput, signal?: AbortSignal) =>
        call('process', input, {
          signal,
          timeoutMs: 10_000,
          key: input.kind === 'search' ? 'find' : input.cacheKey,
        }),
    }),
    [call],
  )
}

interface PendingMetadata {
  readonly file: DiffFile
  readonly patch: FilePatch
}

/** Prepares one batch in the worker; the files that succeed are kept even when another fails. */
async function prepareMetadata(
  client: CodeProcessingClient,
  pending: readonly PendingMetadata[],
  sectionId: string,
  signal: AbortSignal,
): Promise<{
  readonly prepared: readonly (readonly [FilePatch, FileDiffMetadata])[]
  readonly failure: string | null
}> {
  const results = await Promise.allSettled(
    pending.map(async ({ file, patch }) => {
      const result = await client.request(
        { kind: 'metadata', file, patch, cacheKey: `${sectionId}:${diffFileKey(file)}` },
        signal,
      )
      return result.kind === 'metadata' ? ([patch, result.metadata] as const) : null
    }),
  )
  const failure = results.find(result => result.status === 'rejected')
  return {
    prepared: results.flatMap(result => (result.status === 'fulfilled' && result.value ? [result.value] : [])),
    failure:
      failure?.status === 'rejected'
        ? failure.reason instanceof Error
          ? failure.reason.message
          : 'Could not prepare changes.'
        : null,
  }
}

export function useDiffMetadata(
  files: readonly DiffFile[],
  patches: ReadonlyMap<string, { readonly data?: FilePatch | undefined }>,
  sectionId: string,
) {
  const client = useCodeProcessingClient()
  const [cache, setCache] = useState<ReadonlyMap<FilePatch, FileDiffMetadata>>(() => new Map())
  const [error, setError] = useState<string | null>(null)
  // Every loaded patch without metadata yet. Its identity feeds the Effect below, so it changes only with its inputs.
  const pending = useMemo(
    () =>
      files.flatMap((file): PendingMetadata[] => {
        const patch = patches.get(diffFileKey(file))?.data
        return patch !== undefined && !cache.has(patch) ? [{ file, patch }] : []
      }),
    [files, patches, cache],
  )
  useEffect(() => {
    if (pending.length === 0) return
    const controller = new AbortController()
    // One batch, one commit: the code view re-lays out once per loaded batch, not once per file.
    settleWhileLive(
      prepareMetadata(client, pending, sectionId, controller.signal),
      () => !controller.signal.aborted,
      ({ prepared, failure }) => {
        const activePatches = new Set([...patches.values()].flatMap(state => (state.data ? [state.data] : [])))
        if (prepared.length > 0)
          setCache(previous => new Map([...[...previous].filter(([patch]) => activePatches.has(patch)), ...prepared]))
        setError(failure)
      },
      () => undefined,
    )
    return () => controller.abort()
  }, [client, pending, patches, sectionId])
  const metadata = useMemo(
    () =>
      new Map(
        files.map(file => {
          const key = diffFileKey(file)
          const patch = patches.get(key)?.data
          return [
            key,
            (patch ? cache.get(patch) : undefined) ??
              reviewDiffMetadata(file, undefined, `${sectionId}:${key}:pending`),
          ]
        }),
      ),
    [files, patches, sectionId, cache],
  )
  return { metadata, error, client }
}

export function useCodeSearch(
  client: CodeProcessingClient,
  files: readonly CodeSearchFile[],
  options: CodeSearchOptions,
  enabled: boolean,
) {
  const [settled, setSettled] = useState<{
    readonly files: readonly CodeSearchFile[]
    readonly options: CodeSearchOptions
    readonly matches: readonly import('./code-processing-protocol.js').CodeSearchMatch[]
    readonly truncated: boolean
    readonly error: string | null
  } | null>(null)
  useEffect(() => {
    if (!enabled || !options.query) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      settleWhileLive(
        client.request({ kind: 'search', files, options }, controller.signal),
        () => !controller.signal.aborted,
        next => {
          if (next.kind !== 'search') return
          setSettled({ files, options, ...next, error: null })
        },
        cause =>
          setSettled({
            files,
            options,
            matches: [],
            truncated: false,
            error: cause instanceof Error ? cause.message : 'Search failed.',
          }),
      )
    }, 100)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [client, files, options, enabled])
  const current = enabled && options.query && settled?.files === files && settled.options === options ? settled : null
  return {
    matches: current?.matches ?? [],
    truncated: current?.truncated ?? false,
    error: current?.error ?? null,
    pending: enabled && !!options.query && current === null,
  }
}
