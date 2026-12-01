import * as Effect from 'effect/Effect'
import { describe, expect, it } from 'vitest'

import { CommandRunner } from '../src/core/ports/process.js'
import { refreshHarnessPath } from '../src/infrastructure/agent-harnesses/refresh-path.js'

function refresh(environment: NodeJS.ProcessEnv, freshPath: string | undefined, appDirectories: string[] = []) {
  return Effect.runPromise(
    refreshHarnessPath({
      platform: 'win32',
      environment,
      appDirectories,
      readWindowsPath: Effect.succeed(freshPath),
    }).pipe(Effect.provide(CommandRunner.layerWithRunner(() => Effect.die('Unexpected shell command')))),
  )
}

describe('Windows Harness PATH refresh', () => {
  it('uses expanded Machine then User order and appends only missing app-owned entries', async () => {
    const environment = {
      Path: 'C:\\User;C:\\Removed;C:\\Machine;C:\\App\\bin;C:/APP/bin/;C:\\App\\tools;C:\\App-other;C:\\App\\..\\Outside;\\App\\relative',
    }
    await refresh(environment, 'C:\\Machine;C:\\User;C:\\APP\\TOOLS\\', ['C:\\App'])
    expect(environment).toHaveProperty('PATH', 'C:\\Machine;C:\\User;C:\\APP\\TOOLS\\;C:\\App\\bin')
  })

  it('uses the registry value verbatim when no inherited entry belongs to the app', async () => {
    const environment = { PATH: 'C:\\Removed;C:\\Second' }
    const freshPath = 'C:\\First;C:\\Second;C:\\FIRST'
    await refresh(environment, freshPath)
    expect(environment.PATH).toBe(freshPath)
  })

  it('accepts an empty registry PATH and keeps the inherited value on read failure', async () => {
    const environment = { PATH: 'C:\\Removed' }
    await refresh(environment, undefined)
    expect(environment.PATH).toBe('C:\\Removed')
    await refresh(environment, '')
    expect(environment.PATH).toBe('')
  })
})
