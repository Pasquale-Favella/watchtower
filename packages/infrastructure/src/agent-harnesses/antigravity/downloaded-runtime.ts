import { constants } from 'node:fs'
import { access, lstat, open } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import * as Schema from 'effect/Schema'

const decodeActiveRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ releaseId: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)) })),
)
const decodeReleaseRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.String.check(Schema.isPattern(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/)),
      bytes: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  ),
)

async function readSmallFile(file: string): Promise<string> {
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

/** Written only by earlier versions of Watchtower. */
export function downloadedAntigravityDirectory(userData: string): string {
  return resolve(userData, 'harnesses', 'antigravity-runtime')
}

export async function readDownloadedAntigravity(userData: string, platform: NodeJS.Platform) {
  const root = downloadedAntigravityDirectory(userData)
  const active = decodeActiveRecord(await readSmallFile(join(root, 'active.json')))
  if (active._tag === 'None') return undefined
  const release = join(root, 'versions', active.value.releaseId)
  const record = decodeReleaseRecord(await readSmallFile(join(release, 'release.json')))
  if (record._tag === 'None' || !(await lstat(release)).isDirectory()) return undefined
  const windows = platform === 'win32'
  const command = join(release, windows ? 'agy.exe' : 'antigravity')
  const info = await lstat(command)
  if (!info.isFile() || info.size !== record.value.bytes) return undefined
  await access(command, windows ? constants.F_OK : constants.X_OK)
  return { command, version: record.value.version }
}
