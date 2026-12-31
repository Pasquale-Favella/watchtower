import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeServices from '@effect/platform-node/NodeServices'
import { receivedOverSsh } from '@watchtower/shared/rpc/ssh-command'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

import { remoteInvocation, runRemote, sshArguments } from '../src/remote.js'

describe('commands for another machine', () => {
  it('takes --on out wherever it is, and leaves the rest as typed', () => {
    expect(remoteInvocation(['--on', 'server', 'chats', '--json'])).toEqual({
      host: 'server',
      args: ['chats', '--json'],
    })
    expect(remoteInvocation(['chats', '--on=me@server'])).toEqual({ host: 'me@server', args: ['chats'] })
  })

  it('stays on this machine without --on, or when it belongs to the message', () => {
    expect(remoteInvocation(['chats'])).toBeNull()
    expect(remoteInvocation(['run', '--', 'turn', '--on', 'lights'])).toBeNull()
  })

  it.effect('fails without a host instead of running here', () =>
    Effect.gen(function* () {
      for (const args of [
        ['chats', '--on'],
        ['--on', '', 'chats'],
        ['--on=', 'chats'],
      ]) {
        const invocation = remoteInvocation(args)
        if (!invocation) throw new Error('This command would run here.')
        const failure = yield* Effect.flip(runRemote(invocation))
        expect(String(failure)).toContain('after --on')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('never lets a host be read as an SSH option', () => {
    const args = sshArguments({ host: '-oProxyCommand=touch /tmp/x', args: [] }, false)
    expect(args.slice(0, 3)).toEqual(['-T', '--', '-oProxyCommand=touch /tmp/x'])
  })

  it.effect.skipIf(process.platform === 'win32')('delivers a message through the remote shell unchanged', () =>
    Effect.gen(function* () {
      const invocation = { host: "o'host", args: ['run', `it's "quoted" $HOME \`id\` & %PATH% ; ls\nsecond \\'; è\\`] }
      const home = mkdtempSync(join(tmpdir(), 'watchtower-home-'))
      const launcher = join(home, '.local', 'bin', 'watchtower')
      mkdirSync(join(launcher, '..'), { recursive: true })
      writeFileSync(launcher, '#!/bin/sh\nprintf "%s|" "$@"\nexit 4\n', { mode: 0o755 })
      const command = sshArguments(invocation, false).at(-1) ?? ''
      const { status, stdout } = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env: { HOME: home } })
      rmSync(home, { recursive: true })
      expect(status).toBe(4)
      expect(yield* receivedOverSsh(stdout.split('|'))).toEqual(Option.some(invocation))
      expect(yield* receivedOverSsh(['run', 'over-ssh it'])).toEqual(Option.none())
    }),
  )
})
