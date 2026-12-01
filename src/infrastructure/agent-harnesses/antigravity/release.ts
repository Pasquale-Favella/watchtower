import { randomUUID } from 'node:crypto'
import { open, rename, rm, writeFile } from 'node:fs/promises'

import * as Schema from 'effect/Schema'

export const manifestBase = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
export const maxRuntimeBytes = 512 * 1024 * 1024
const version = Schema.String.check(Schema.isPattern(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/))
const releaseId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
const manifest = Schema.Struct({
  version,
  url: Schema.String,
  sha512: Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{128}$/)),
})
const activeRecord = Schema.fromJsonString(Schema.Struct({ releaseId }))
const releaseRecord = Schema.fromJsonString(
  Schema.Struct({
    version,
    bytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxRuntimeBytes })),
  }),
)
export const decodeManifest = Schema.decodeUnknownOption(manifest)
export const decodeActiveRecord = Schema.decodeUnknownOption(activeRecord)
export const decodeReleaseRecord = Schema.decodeUnknownOption(releaseRecord)
export const encodeActiveRecord = Schema.encodeSync(activeRecord)
export const encodeReleaseRecord = Schema.encodeSync(releaseRecord)

export interface ReleaseTarget {
  readonly manifest: string
  readonly folder: string
  readonly artifact: string
  readonly executable: string
  readonly archive: boolean
}

export function antigravityTarget(platform: NodeJS.Platform, arch: string, musl = false): ReleaseTarget | undefined {
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) return undefined
  const windows = platform === 'win32'
  const os = windows ? 'windows' : platform
  const suffix = platform === 'linux' && musl ? '_musl' : ''
  const assetOs = platform === 'darwin' ? 'mac' : os
  return {
    manifest: `${os}_${arch === 'x64' ? 'amd64' : arch}${suffix}.json`,
    folder: `${os}-${arch === 'x64' ? 'x64' : 'arm'}${suffix.replace('_', '-')}`,
    artifact: `cli_${assetOs}_${arch}${suffix}.${windows ? 'exe' : 'tar.gz'}`,
    executable: windows ? 'agy.exe' : 'antigravity',
    archive: !windows,
  }
}

export function parseAntigravityRelease(value: unknown, target: ReleaseTarget) {
  const decoded = decodeManifest(value)
  if (decoded._tag === 'None') return undefined
  const release = decoded.value
  const prefix = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${release.version}-`
  if (!release.url.startsWith(prefix)) return undefined
  const suffix = release.url.slice(prefix.length)
  const build = /^\d+\//.exec(suffix)
  if (!build || suffix.slice(build[0].length) !== `${target.folder}/${target.artifact}`) return undefined
  return { ...release, sha512: release.sha512.toLowerCase() }
}

export function isOlderAntigravityRelease(offered: string, installed: string): boolean {
  const installedComponents = installed.split('.').map(Number)
  for (const [index, component] of offered.split('.').map(Number).entries()) {
    const previous = installedComponents[index] ?? 0
    if (component !== previous) return component < previous
  }
  return false
}

export function currentAntigravityTarget(): ReleaseTarget | undefined {
  const musl =
    process.platform === 'linux' &&
    !Object.hasOwn((process.report.getReport() as { header: object }).header, 'glibcVersionRuntime')
  return antigravityTarget(process.platform, process.arch, musl)
}

export async function readSmallFile(file: string): Promise<string> {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(8193)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead === buffer.length) throw new Error('Record exceeds its size limit.')
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

export async function writeAtomic(file: string, contents: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
