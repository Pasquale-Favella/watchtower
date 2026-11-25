import { describe, expect, it } from 'vitest'

import {
  antigravityTarget,
  isOlderAntigravityRelease,
  parseAntigravityRelease,
} from '@/infrastructure/agent-harnesses/antigravity/release.js'

const sha512 = 'A'.repeat(128)
const base = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/'

describe('Antigravity release manifest', () => {
  it('maps every supported platform to its manifest, folder and artifact', () => {
    expect(antigravityTarget('win32', 'x64')).toEqual({
      manifest: 'windows_amd64.json',
      folder: 'windows-x64',
      artifact: 'cli_windows_x64.exe',
      executable: 'agy.exe',
      archive: false,
    })
    expect(antigravityTarget('darwin', 'arm64')).toMatchObject({
      manifest: 'darwin_arm64.json',
      folder: 'darwin-arm',
      artifact: 'cli_mac_arm64.tar.gz',
      executable: 'antigravity',
      archive: true,
    })
    expect(antigravityTarget('linux', 'x64', true)).toMatchObject({
      manifest: 'linux_amd64_musl.json',
      folder: 'linux-x64-musl',
      artifact: 'cli_linux_x64_musl.tar.gz',
    })
    expect(antigravityTarget('freebsd', 'x64')).toBeUndefined()
    expect(antigravityTarget('linux', 'ia32')).toBeUndefined()
  })

  it('accepts only the expected download URL for the target and normalises the checksum', () => {
    const target = antigravityTarget('linux', 'arm64')
    if (!target) throw new Error('expected a target')
    const url = `${base}2.0.1-77/linux-arm/cli_linux_arm64.tar.gz`
    expect(parseAntigravityRelease({ version: '2.0.1', url, sha512 }, target)).toEqual({
      version: '2.0.1',
      url,
      sha512: 'a'.repeat(128),
    })
    for (const rejected of [
      url.replace('https://', 'http://'),
      url.replace('storage.googleapis.com', 'storage.googleapis.com.example.org'),
      `${base}2.0.2-77/linux-arm/cli_linux_arm64.tar.gz`,
      `${base}2.0.1-77/linux-x64/cli_linux_x64.tar.gz`,
      `${base}2.0.1-build/linux-arm/cli_linux_arm64.tar.gz`,
      `${url}?redirect=1`,
    ])
      expect(parseAntigravityRelease({ version: '2.0.1', url: rejected, sha512 }, target)).toBeUndefined()
    expect(parseAntigravityRelease({ version: '2.0.1', url, sha512: 'x'.repeat(128) }, target)).toBeUndefined()
    expect(parseAntigravityRelease({ version: '2.0', url, sha512 }, target)).toBeUndefined()
  })

  it('never offers a release older than the installed one', () => {
    expect(isOlderAntigravityRelease('1.9.0', '1.10.0')).toBe(true)
    expect(isOlderAntigravityRelease('1.10.0', '1.9.9')).toBe(false)
    expect(isOlderAntigravityRelease('1.2.3', '1.2.3')).toBe(false)
  })
})
