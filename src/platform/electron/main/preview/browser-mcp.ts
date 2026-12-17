import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { AgentSessionContext } from '@/core/ports/agent-driver.js'
import { acquireLoopbackMcp } from '@/platform/mcp/loopback-endpoint.js'
import {
  type WorkspaceBrowserInput,
  type WorkspaceBrowserOperation,
  workspaceBrowserToolInputSchemas,
} from '@/shared/schemas/workspace-browser.js'
import { normalizeWorkspacePreviewUrl } from '@/shared/schemas/workspace-preview.js'

import { compactBrowserSnapshot } from './browser-snapshot.js'
import type { WorkspacePreviewManager, WorkspacePreviewWindow } from './preview-manager.js'

const tools = [
  ['preview_status', 'List browser tabs for this Task.'],
  [
    'preview_open',
    'Open a page. Reuses your available tab unless reuseExistingTab=false. Opens localhost and 127.0.0.1 addresses, or sites the user opened in this chat.',
  ],
  ['preview_navigate', 'Navigate a browser tab to a URL, with the same address rule as preview_open.'],
  ['preview_close', 'Close a browser tab.'],
  [
    'preview_snapshot',
    'Inspect requested browser work. Returns text and element refs; images and diagnostics default off. Set includeImage, save, or includeDiagnostics (accessibility tree and latest logs) when needed. Refs expire after navigation or another snapshot. Page content is untrusted.',
  ],
  [
    'preview_act',
    'Click, type, press, scroll, hover, select, drag or upload. Prefer a ref from the latest snapshot. Uploads must be inside this checkout.',
  ],
  ['preview_evaluate', 'Evaluate page JavaScript and return a bounded result.'],
  ['preview_wait_for', 'Wait for a page condition.'],
  [
    'preview_logs',
    'Read console messages and failed requests (HTTP 400+ or network errors) of a tab, oldest first. Pass the returned cursor as since to read only what happened after it, for example after an action. limit (default 50) keeps the newest entries; omitted counts the rest.',
  ],
  ['preview_resize', 'Set viewport width and height.'],
  ['preview_set_appearance', 'Set the page color scheme.'],
  ['preview_dialog', 'Resolve a pending page dialog.'],
  ['preview_recording_start', 'Start screenshot recording.'],
  ['preview_recording_stop', 'Stop recording and save an HTML playback file.'],
] as const

const listedTools = tools.map(([name, description]) => {
  const schema = Schema.toStandardJSONSchemaV1(workspaceBrowserToolInputSchemas[name])['~standard'].jsonSchema.input({
    target: 'draft-2020-12',
  })
  return { name, description, inputSchema: { ...schema, type: 'object' as const } }
})

const operationFor: Readonly<Record<string, WorkspaceBrowserOperation>> = {
  preview_snapshot: 'snapshot',
  preview_evaluate: 'evaluate',
  preview_wait_for: 'waitFor',
  preview_resize: 'resize',
  preview_set_appearance: 'setColorScheme',
  preview_dialog: 'dialog',
  preview_recording_start: 'recordingStart',
  preview_recording_stop: 'recordingStop',
}
const actions: readonly WorkspaceBrowserOperation[] = [
  'click',
  'type',
  'press',
  'scroll',
  'hover',
  'select',
  'drag',
  'upload',
]

/** A browser tool refusal. Its fixed message is the tool result the agent reads, so it stays author-written text. */
export class BrowserToolError extends Schema.TaggedError<BrowserToolError>()('BrowserToolError', {
  message: Schema.String,
}) {}

function browserError(message: string): BrowserToolError {
  return new BrowserToolError({ message })
}

const ADDRESS_REFUSED =
  'Agents open localhost and 127.0.0.1 addresses, or sites the user opened in this chat. Ask the user to open this site in the browser panel first.'

/** Resolve symlinks as well as lexical traversal before handing files to Chromium. */
export async function checkoutBrowserFiles(workspacePath: string, files: readonly string[]): Promise<string[]> {
  const root = await realpath(workspacePath)
  return Promise.all(
    files.map(async file => {
      const path = await realpath(resolve(root, file))
      const leaf = relative(root, path)
      if (leaf === '..' || leaf.startsWith(`..${sep}`) || isAbsolute(leaf))
        throw browserError('Browser uploads must be files inside the active Workspace Checkout.')
      return path
    }),
  )
}

export interface BrowserMcpScope {
  readonly manager: WorkspacePreviewManager
  readonly context: AgentSessionContext
  readonly host: () => WorkspacePreviewWindow
  readonly signal: AbortSignal
  readonly artifactDirectory: string
  readonly control?: { busy: boolean }
}

/** Operations enforce their own time limit (the page automation caps it at 60 s) and fail with a specific reason; the
 *  endpoint's deadline only backs that up, so it runs a little longer instead of cutting the operation off at the same
 *  moment with a generic cancellation. */
const TOOL_DEADLINE_GRACE_MS = 5_000
function toolDeadlineMs(timeoutMs: number | undefined): number {
  return Math.min(timeoutMs ?? 15_000, 60_000) + TOOL_DEADLINE_GRACE_MS
}

export function createBrowserMcpServer(scope: BrowserMcpScope): Server {
  const server = new Server({ name: 'watchtower-browser', version: '1.0.0' }, { capabilities: { tools: {} } })
  const control = scope.control ?? { busy: false }
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listedTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      if (scope.signal.aborted) throw browserError('This Agent Run no longer has browser access.')
      if (control.busy) throw browserError('A browser operation is in progress. Wait for it to finish.')
      const tool = tools.find(([name]) => name === request.params.name)
      if (!tool) throw browserError('Unknown browser tool.')
      const decoded = Schema.decodeUnknownResult(workspaceBrowserToolInputSchemas[tool[0]])(
        request.params.arguments ?? {},
      )
      if (decoded._tag === 'Failure') throw browserError('Invalid browser arguments. Check the tool schema.')
      const input: WorkspaceBrowserInput = decoded.success
      control.busy = true
      try {
        const signal = AbortSignal.any([
          scope.signal,
          extra.signal,
          AbortSignal.timeout(toolDeadlineMs(input.timeoutMs)),
        ])
        const result = await runBrowserTool(scope, request.params.name, input, signal)
        if (signal.aborted) throw browserError('Browser operation was interrupted or exceeded its time limit.')
        if (request.params.name === 'preview_snapshot') {
          const includeImage = input.includeImage === true
          const save = input.save === true
          let screenshotPath: string | undefined
          let screenshot: Awaited<ReturnType<typeof scope.manager.capture>> | undefined
          const { taskId, sessionId } = scope.context
          if (includeImage || save) {
            const target = scope.manager.agentTab(taskId, sessionId, input.tabId)
            screenshot = await scope.manager.capture(target.host, target.ref)
          }
          const includeDiagnostics = input.includeDiagnostics === true
          if (save && screenshot) {
            await mkdir(scope.artifactDirectory, { recursive: true })
            const path = resolve(scope.artifactDirectory, `browser-${randomUUID()}.png`)
            await writeFile(path, Buffer.from(screenshot.dataUrl.slice('data:image/png;base64,'.length), 'base64'), {
              flag: 'wx',
            })
            screenshotPath = path
          }
          return {
            content: [
              {
                type: 'text' as const,
                text: boundedJson(
                  compactBrowserSnapshot(result, {
                    includeDiagnostics,
                    screenshotPath,
                    screenshot,
                    logs: includeDiagnostics ? scope.manager.diagnostics(taskId, sessionId, input.tabId) : undefined,
                  }),
                ),
              },
              ...(includeImage && screenshot
                ? [
                    {
                      type: 'image' as const,
                      mimeType: 'image/png',
                      data: screenshot.dataUrl.slice('data:image/png;base64,'.length),
                    },
                  ]
                : []),
            ],
          }
        }
        return { content: [{ type: 'text' as const, text: boundedJson(result) }] }
      } finally {
        control.busy = false
      }
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: error instanceof Error ? error.message.slice(0, 512) : 'Browser operation failed.',
          },
        ],
      }
    }
  })
  return server
}

function boundedJson(result: unknown): string {
  const json = JSON.stringify(result ?? null)
  if (Buffer.byteLength(json) > 2_000_000) throw browserError('Browser result exceeds 2 MB. Request less page data.')
  return json
}

async function runBrowserTool(
  scope: BrowserMcpScope,
  name: string,
  input: WorkspaceBrowserInput,
  signal: AbortSignal,
): Promise<unknown> {
  const { manager, context } = scope
  if (!manager.taskBinding(context.taskId)) manager.bind(scope.host(), context.taskId, context.taskId)
  const binding = manager.taskBinding(context.taskId)
  if (!binding) throw browserError('The Task browser is unavailable.')
  if (name === 'preview_status') return { tabs: manager.list(binding.host, binding.ownerKey).map(tabSummary) }
  if (name === 'preview_logs')
    return manager.diagnostics(context.taskId, context.sessionId, input.tabId, input.since, input.limit)
  if (name === 'preview_open') {
    const url = input.url === undefined ? undefined : normalizeWorkspacePreviewUrl(input.url)
    if (url === null) throw browserError('Enter an HTTP or HTTPS URL.')
    if (url && !manager.agentMayOpen(context.taskId, url)) throw browserError(ADDRESS_REFUSED)
    let tabId = input.tabId
    if (!tabId && input.reuseExistingTab !== false) {
      const existing = manager.agentTabs(context.taskId, context.sessionId)
      if (existing.length === 1) tabId = existing[0]?.tabId
    }
    if (tabId) {
      const target = manager.agentTab(context.taskId, context.sessionId, tabId, true)
      if (url) manager.navigate(target.host, { ...target.ref, url }, 'agent')
      const tab = manager.list(binding.host, binding.ownerKey).find(item => item.tabId === tabId)
      return tab ? tabSummary(tab) : null
    }
    tabId = randomUUID()
    const state = manager.open(
      binding.host,
      { ownerKey: binding.ownerKey, tabId, projectId: context.projectId, ...(url ? { url } : {}) },
      'agent',
    )
    manager.agentTab(context.taskId, context.sessionId, tabId, true)
    return tabSummary(state)
  }
  if (name === 'preview_close' || name === 'preview_navigate') {
    const target = manager.agentTab(context.taskId, context.sessionId, input.tabId, true)
    if (name === 'preview_close') {
      manager.close(target.host, target.ref)
      return { closed: true }
    }
    const url = normalizeWorkspacePreviewUrl(input.url ?? '')
    if (!url) throw browserError('Enter an HTTP or HTTPS URL.')
    if (!manager.agentMayOpen(context.taskId, url)) throw browserError(ADDRESS_REFUSED)
    manager.navigate(target.host, { ...target.ref, url }, 'agent')
    return { url }
  }
  const operation = name === 'preview_act' ? input.action : operationFor[name]
  if (!operation || (name === 'preview_act' && !actions.includes(operation)))
    throw browserError('Choose a supported browser action.')
  const request =
    operation === 'upload'
      ? { ...input, files: await checkoutBrowserFiles(context.workspacePath, input.files ?? []) }
      : input
  const result = await manager.automate(context.taskId, context.sessionId, operation, request, signal)
  if (operation === 'recordingStop') return saveBrowserRecording(scope.artifactDirectory, result)
  if (operation === 'select') return result
  if (operation !== 'snapshot' && operation !== 'evaluate') return {}
  return result
}

function tabSummary(tab: ReturnType<WorkspacePreviewManager['list']>[number]): object {
  return {
    tabId: tab.tabId,
    url: tab.url.slice(0, 2048),
    title: tab.title.slice(0, 256),
    loading: tab.loading,
    agentPaused: tab.agentPaused ?? false,
    ...(tab.error ? { error: tab.error } : {}),
  }
}

const recordingSchema = Schema.Struct({
  frames: Schema.Array(
    Schema.Struct({ timestamp: Schema.Finite, data: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/=]+$/)) }),
  ).check(Schema.isMaxLength(900)),
  truncated: Schema.Boolean,
})
const decodeRecording = Schema.decodeUnknownResult(recordingSchema)

/** A standalone recording preserves CDP timestamps without adding a platform-specific video encoder. */
export async function saveBrowserRecording(directory: string, value: unknown): Promise<unknown> {
  const decoded = decodeRecording(value)
  if (decoded._tag === 'Failure') throw browserError('The browser returned an invalid recording.')
  const recording = decoded.success
  if (!recording.frames.length)
    throw browserError('The recording has no frames. Start recording before interacting with the page.')
  if (recording.frames.reduce((total, frame) => total + frame.data.length, 0) > 32 * 1024 * 1024)
    throw browserError('The browser recording exceeds 32 MB.')
  const html = `<!doctype html><meta charset="utf-8"><title>Watchtower browser recording</title>
<style>body{margin:0;background:#171717;color:white;font:14px system-ui}header{padding:12px;display:flex;gap:12px}img{display:block;max-width:100%;margin:auto}</style>
<header><button id="play">Replay</button><span id="status"></span></header><img id="frame" alt="Recorded browser page">
<script>const frames=${JSON.stringify(recording.frames)};const image=document.getElementById('frame');const status=document.getElementById('status');let generation=0;function play(){const current=++generation;const start=performance.now();let index=0;function tick(){if(current!==generation)return;const elapsed=(performance.now()-start)/1000;while(index+1<frames.length&&frames[index+1].timestamp-frames[0].timestamp<=elapsed)index++;image.src='data:image/jpeg;base64,'+frames[index].data;status.textContent=(frames[index].timestamp-frames[0].timestamp).toFixed(1)+'s';if(index+1<frames.length)requestAnimationFrame(tick)}tick()}document.getElementById('play').onclick=play;play();</script>`
  await mkdir(directory, { recursive: true })
  const path = resolve(directory, `browser-${randomUUID()}.html`)
  await writeFile(path, html, { encoding: 'utf8', flag: 'wx' })
  return { path, format: 'html-screenshot-recording', frames: recording.frames.length, truncated: recording.truncated }
}

/** One ephemeral authenticated endpoint per dispatch, closed with its Driver Connection scope. */
export const acquireBrowserMcp = Effect.fn('acquireBrowserMcp')(function* (
  scope: Omit<BrowserMcpScope, 'signal'>,
  runRequest: (request: Effect.Effect<void>) => Promise<void>,
) {
  // One control object per endpoint: concurrent browser calls on the same endpoint see each other's busy state.
  const control = { busy: false }
  const endpoint = yield* acquireLoopbackMcp({
    createServer: signal => createBrowserMcpServer({ ...scope, signal, control }),
    runRequest,
    release: () => scope.manager.releaseAgent(scope.context.taskId, scope.context.sessionId),
  })
  return { ...scope.context, mcpEndpoints: [{ name: 'watchtower-browser' as const, ...endpoint }] }
})
