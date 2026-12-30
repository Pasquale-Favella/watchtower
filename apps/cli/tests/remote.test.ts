import { execFileSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { remoteInvocation, sshArguments } from '../src/remote.js'

describe('commands for another machine', () => {
  it('takes --on out wherever it is, and leaves the rest as typed', () => {
    expect(remoteInvocation(['--on', 'server', 'chats', '--json'])).toEqual({
      host: 'server',
      args: ['chats', '--json'],
    })
    expect(remoteInvocation(['chats', '--on=me@server'])).toEqual({ host: 'me@server', args: ['chats'] })
  })

  it('stays on this machine without a host, or when --on belongs to the message', () => {
    expect(remoteInvocation(['chats'])).toBeNull()
    expect(remoteInvocation(['chats', '--on'])).toBeNull()
    expect(remoteInvocation(['run', '--', 'turn', '--on', 'lights'])).toBeNull()
  })

  it('never lets a host be read as an SSH option', () => {
    const args = sshArguments({ host: '-oProxyCommand=touch /tmp/x', args: [] }, false)
    expect(args.slice(0, 3)).toEqual(['-T', '--', '-oProxyCommand=touch /tmp/x'])
  })

  it.skipIf(process.platform === 'win32')('delivers a message through the remote shell unchanged', () => {
    const message = `it's "quoted" $HOME \`id\` ; ls\nsecond line`
    const command = sshArguments({ host: "o'host", args: ['run', message] }, false).at(-1) ?? ''
    const shown = command.replace('~/.local/bin/watchtower', `sh -c 'printf "%s|" "$WATCHTOWER_SSH_NAME" "$@"' sh`)
    expect(execFileSync('/bin/sh', ['-c', shown], { encoding: 'utf8' })).toBe(`o'host|run|${message}|`)
  })
})
