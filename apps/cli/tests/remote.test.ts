import { execFileSync } from 'node:child_process'

import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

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

  it.skipIf(process.platform === 'win32')('delivers a message through the remote shell unchanged', () => {
    const message = `it's "quoted" $HOME \`id\` ; ls\nsecond \\'; line\\`
    const command = sshArguments({ host: "o'host", args: ['run', message] }, false).at(-1) ?? ''
    const shown = command.replace('~/.local/bin/watchtower', `sh -c 'printf "%s|" "$WATCHTOWER_SSH_NAME" "$@"' sh`)
    expect(execFileSync('/bin/sh', ['-c', shown], { encoding: 'utf8' })).toBe(`o'host|run|${message}|`)
  })
})
