import { describe, expect, it } from 'vitest'

import { makeSpawnHelperRepair, type SpawnHelperSource } from '../src/terminal/spawn-helper.js'

const root = '/repo/node_modules/node-pty'

/** An installed package as file modes by path; `chmod` changes them and records each call. */
function installation(modes: Record<string, number>, overrides: Partial<SpawnHelperSource> = {}) {
  const changed: string[] = []
  const repair = makeSpawnHelperRepair({
    platform: 'darwin',
    arch: 'arm64',
    packageDirectory: () => root,
    files: {
      exists: file => file in modes,
      isExecutable: file => ((modes[file] ?? 0) & 0o111) !== 0,
      chmod: (file, mode) => {
        changed.push(file)
        modes[file] = mode
      },
    },
    ...overrides,
  })
  return { repair, modes, changed }
}

const prebuilt = (directory: string, helperMode: number) => ({
  [`${directory}/pty.node`]: 0o644,
  [`${directory}/spawn-helper`]: helperMode,
})

describe('macOS spawn helper repair', () => {
  it('makes the published prebuilt helper executable, once', () => {
    const helper = `${root}/prebuilds/darwin-arm64/spawn-helper`
    const { repair, modes, changed } = installation({
      ...prebuilt(`${root}/prebuilds/darwin-arm64`, 0o644),
      ...prebuilt(`${root}/prebuilds/darwin-x64`, 0o644),
    })
    repair()
    repair()
    expect(modes[helper]).toBe(0o755)
    expect(changed).toEqual([helper])
  })

  it('leaves a helper that is already executable alone', () => {
    const { repair, changed } = installation(prebuilt(`${root}/prebuilds/darwin-arm64`, 0o755))
    repair()
    expect(changed).toEqual([])
  })

  it('repairs the helper of the locally built binding, which node-pty loads before a prebuild', () => {
    const { repair, changed } = installation({
      ...prebuilt(`${root}/build/Release`, 0o644),
      ...prebuilt(`${root}/prebuilds/darwin-arm64`, 0o644),
    })
    repair()
    expect(changed).toEqual([`${root}/build/Release/spawn-helper`])
  })

  it.each(['app.asar', 'app.asar.unpacked'])('repairs the unpacked helper of a package resolved in %s', archive => {
    const resources = '/Applications/Watchtower.app/Contents/Resources'
    const unpacked = `${resources}/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64`
    const { repair, changed } = installation(prebuilt(unpacked, 0o644), {
      packageDirectory: () => `${resources}/${archive}/node_modules/node-pty`,
    })
    repair()
    expect(changed).toEqual([`${unpacked}/spawn-helper`])
  })

  it('tries again after a repair that failed', () => {
    let attempts = 0
    const { repair } = installation(prebuilt(`${root}/prebuilds/darwin-arm64`, 0o644), {
      files: {
        exists: () => true,
        isExecutable: () => false,
        chmod: () => {
          attempts += 1
          if (attempts === 1) throw new Error('read-only file system')
        },
      },
    })
    expect(repair).toThrow('read-only file system')
    repair()
    repair()
    expect(attempts).toBe(2)
  })

  it.each(['win32', 'linux'] as const)('does nothing on %s', platform => {
    const { repair } = installation(
      {},
      {
        platform,
        packageDirectory: () => {
          throw new Error('must not look for the package')
        },
      },
    )
    expect(repair).not.toThrow()
  })
})
