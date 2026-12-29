import { projectIdSchema } from '@watchtower/shared/schemas/workspace'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sonner = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }))
vi.mock('sonner', () => ({ toast: sonner }))

import { harnessUpdateToastId } from '@/renderer/features/updates/use-update-toasts.js'
import { type PullRequestCommand, pullRequestCommandSlot } from '@/renderer/features/workspace/pull-requests/lib.js'
import { closeSurfacesToastId } from '@/renderer/features/workspace/right-panel/close-panel-surfaces.js'
import {
  reportCommand,
  reportCommandResult,
  reportOperation,
  showErrorToast,
  showSuccessToast,
} from '@/renderer/platform/lib/error-toast.js'

beforeEach(() => {
  sonner.error.mockReset()
  sonner.success.mockReset()
  sonner.dismiss.mockReset()
})

describe('error toasts', () => {
  it('stay up until closed, with or without a recovery action', () => {
    showErrorToast('a', 'Could not save', 'Disk full')
    showErrorToast('b', 'Could not open', null, { label: 'Retry', onClick: () => undefined })
    expect(sonner.error).toHaveBeenNthCalledWith(1, 'Could not save', {
      id: 'a',
      duration: Number.POSITIVE_INFINITY,
      description: 'Disk full',
    })
    expect(sonner.error.mock.calls[1]?.[1]).toMatchObject({
      id: 'b',
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Retry' },
    })
  })
})

describe('reportCommandResult', () => {
  it('raises a failure once, under its slot', () => {
    expect(reportCommandResult('settings:aliases:add', "Couldn't add the alias", { ok: false, message: 'Busy' })).toBe(
      false,
    )
    expect(sonner.error).toHaveBeenCalledTimes(1)
    expect(sonner.error.mock.calls[0]?.[1]).toMatchObject({ id: 'settings:aliases:add', description: 'Busy' })
    expect(sonner.dismiss).not.toHaveBeenCalled()
  })

  it('closes the failure an earlier attempt left once a retry succeeds', () => {
    expect(reportCommandResult('settings:aliases:add', "Couldn't add the alias", { ok: true })).toBe(true)
    expect(sonner.dismiss).toHaveBeenCalledWith('settings:aliases:add')
    expect(sonner.error).not.toHaveBeenCalled()
  })
})

describe('reportCommand', () => {
  it('reports an interrupted command as a failure instead of leaving the rejection unhandled', async () => {
    await expect(
      reportCommand(
        'settings:pricing:set',
        "Couldn't save the price override",
        Promise.reject(new Error('interrupted')),
      ),
    ).resolves.toBe(false)
    expect(sonner.error.mock.calls[0]?.[1]).toMatchObject({ id: 'settings:pricing:set' })
  })

  it('resolves the outcome of a finished command', async () => {
    await expect(
      reportCommand('settings:aliases:add', "Couldn't add the alias", Promise.resolve({ ok: true })),
    ).resolves.toBe(true)
    expect(sonner.dismiss).toHaveBeenCalledWith('settings:aliases:add')
  })
})

describe('reportOperation', () => {
  it('describes a rejected operation under its slot', async () => {
    const done = await reportOperation(
      'workspace:composer:c-1:stop',
      "Couldn't stop the Run",
      Promise.reject(new Error('Busy')),
      cause => (cause instanceof Error ? cause.message : 'Unknown'),
    )
    expect(done).toBe(false)
    expect(sonner.error).toHaveBeenCalledWith("Couldn't stop the Run", {
      id: 'workspace:composer:c-1:stop',
      duration: Number.POSITIVE_INFINITY,
      description: 'Busy',
    })
    expect(sonner.dismiss).not.toHaveBeenCalled()
  })

  it('closes the failure an earlier attempt left once a retry succeeds', async () => {
    const done = await reportOperation(
      'workspace:composer:c-1:stop',
      "Couldn't stop the Run",
      Promise.resolve({ accepted: true }),
      () => 'Unknown',
    )
    expect(done).toBe(true)
    expect(sonner.dismiss).toHaveBeenCalledWith('workspace:composer:c-1:stop')
    expect(sonner.error).not.toHaveBeenCalled()
  })
})

describe('showSuccessToast', () => {
  it('clears the duration and description of the failure that held its slot', () => {
    showSuccessToast('workspace:copy-chat:t-1', 'Copied')
    expect(sonner.success.mock.calls[0]).toStrictEqual([
      'Copied',
      { id: 'workspace:copy-chat:t-1', duration: undefined, description: undefined },
    ])
  })
})

describe('harnessUpdateToastId', () => {
  it('gives the next result a new id once a result was seen', () => {
    expect(harnessUpdateToastId(0)).toBe(harnessUpdateToastId(0))
    expect(harnessUpdateToastId(1)).not.toBe(harnessUpdateToastId(0))
  })
})

describe('pullRequestCommandSlot', () => {
  const target = {
    projectId: projectIdSchema.make('project-1'),
    number: 7,
    expectedRepository: { kind: 'github', host: 'github.com', nameWithOwner: 'owner/repository' },
  } as const
  const action = (name: 'merge' | 'update-branch', headRevision?: string): PullRequestCommand => ({
    tag: 'pull-requests:action',
    request: { ...target, action: name, ...(headRevision ? { headRevision } : {}) },
  })
  const reply = (threadId: string, body: string): PullRequestCommand => ({
    tag: 'pull-requests:reply',
    request: { ...target, threadId, body },
  })
  const resolve = (threadId: string): PullRequestCommand => ({
    tag: 'pull-requests:resolveThread',
    request: { ...target, threadId, resolved: true },
  })

  it('separates merge from update-branch and keeps a retried merge in its slot', () => {
    expect(pullRequestCommandSlot(action('merge'))).not.toBe(pullRequestCommandSlot(action('update-branch')))
    expect(pullRequestCommandSlot(action('merge', 'a'.repeat(40)))).toBe(pullRequestCommandSlot(action('merge')))
  })

  it('separates threads, and replying to a thread from resolving it', () => {
    const slots = [reply('t-1', 'Hi'), reply('t-2', 'Hi'), resolve('t-1'), resolve('t-2')].map(pullRequestCommandSlot)
    expect(new Set(slots).size).toBe(4)
    expect(pullRequestCommandSlot(reply('t-1', 'Edited'))).toBe(slots[0])
  })
})

describe('closeSurfacesToastId', () => {
  it('separates tabs, and one tab from a bulk close that includes it', () => {
    const ids = [['browser:a'], ['browser:b'], ['browser:a', 'browser:b']] as const
    expect(new Set(ids.map(closeSurfacesToastId)).size).toBe(3)
  })
})
