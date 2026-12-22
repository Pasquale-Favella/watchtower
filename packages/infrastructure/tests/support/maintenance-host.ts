import { type CommandRun, makeRecordingCommandRunner } from '@watchtower/core/ports/process'
import * as Effect from 'effect/Effect'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Layer from 'effect/Layer'

import type { MaintenanceHost } from '../../src/agent-harnesses/maintenance/host.js'

/** A Linux host with no commands and no files; a test adds the facts it needs. */
export function fakeHost(overrides: Partial<MaintenanceHost> = {}): MaintenanceHost {
  return {
    platform: 'linux',
    env: {},
    homeDir: '/home/u',
    which: () => null,
    realpath: path => path,
    exists: () => false,
    readText: () => null,
    listDir: () => [],
    readShim: () => null,
    packageVersion: () => null,
    ...overrides,
  }
}

/** Answers whole command lines with exit code 0; every other command fails. */
export const respond =
  (answers: Record<string, string>): CommandRun =>
  (command, args) => {
    const answer = answers[[command, ...args].join(' ')]
    return Effect.succeed(answer === undefined ? { stdout: '', exitCode: 1 } : { stdout: answer, exitCode: 0 })
  }

/** Records every request and answers it with `handle`. */
export function fakeHttp(handle: () => Effect.Effect<Response>) {
  const requests: Array<{ readonly url: string; readonly headers: Readonly<Record<string, string | undefined>> }> = []
  const client = HttpClient.make((request, url) => {
    requests.push({ url: url.toString(), headers: { ...request.headers } })
    return Effect.map(handle(), response => HttpClientResponse.fromWeb(request, response))
  })
  return { requests, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

/** Command and HTTP fakes for one lookup; without `handle` any request answers 404. */
export function fakeSources(run: CommandRun, handle = () => Effect.succeed(new Response('', { status: 404 }))) {
  const runner = makeRecordingCommandRunner(run)
  const http = fakeHttp(handle)
  return { calls: runner.calls, requests: http.requests, layer: Layer.merge(runner.layer, http.layer) }
}
