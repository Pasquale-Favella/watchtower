import { promisify } from 'node:util'
import { brotliDecompress, inflate } from 'node:zlib'

export interface FontFile {
  readonly extension: 'woff2' | 'woff' | 'ttf' | 'otf'
  readonly family: string
  /** Two numbers for a variable font. */
  readonly weight: string
  readonly style: 'normal' | 'italic'
}

type Tables = (tag: string) => Promise<Buffer | null>

const unpackBrotli = promisify(brotliDecompress)
const unpackZlib = promisify<Buffer, { maxOutputLength: number }, Buffer>(inflate)
const UNPACKED_MAX_BYTES = 64 * 1024 * 1024

const tagAt = (bytes: Buffer, offset: number) => bytes.toString('latin1', offset, offset + 4)

function plainTables(bytes: Buffer): Tables {
  const records = new Map<string, Buffer>()
  for (let index = 0; index < bytes.readUInt16BE(4); index += 1) {
    const at = 12 + index * 16
    const offset = bytes.readUInt32BE(at + 8)
    records.set(tagAt(bytes, at), bytes.subarray(offset, offset + bytes.readUInt32BE(at + 12)))
  }
  return tag => Promise.resolve(records.get(tag) ?? null)
}

function woffTables(bytes: Buffer): Tables {
  const records = new Map<string, { readonly data: Buffer; readonly packed: boolean }>()
  for (let index = 0; index < bytes.readUInt16BE(12); index += 1) {
    const at = 44 + index * 20
    const offset = bytes.readUInt32BE(at + 4)
    const length = bytes.readUInt32BE(at + 8)
    records.set(tagAt(bytes, at), {
      data: bytes.subarray(offset, offset + length),
      packed: length < bytes.readUInt32BE(at + 12),
    })
  }
  return async tag => {
    const record = records.get(tag)
    if (!record) return null
    return record.packed ? unpackZlib(record.data, { maxOutputLength: UNPACKED_MAX_BYTES }) : record.data
  }
}

/** The places in WOFF2's list of known tables that matter here. */
const WOFF2_TAGS: Readonly<Record<number, string>> = {
  1: 'head',
  5: 'name',
  6: 'OS/2',
  10: 'glyf',
  11: 'loca',
  47: 'fvar',
}
const WOFF2_OTHER_TAG = 63
const WOFF2_UNCHANGED = 3

async function woff2Tables(bytes: Buffer): Promise<Tables> {
  let at = 48
  const readLength = () => {
    let value = 0
    for (let index = 0; index < 5; index += 1) {
      const byte = bytes.readUInt8(at)
      at += 1
      value = value * 128 + (byte & 127)
      if (byte < 128) return value
    }
    throw new RangeError('A length is too long')
  }
  const records = new Map<string, { readonly offset: number; readonly length: number }>()
  let offset = 0
  for (let index = 0; index < bytes.readUInt16BE(12); index += 1) {
    const flags = bytes.readUInt8(at)
    at += 1
    const known = flags & 63
    if (known === WOFF2_OTHER_TAG) at += 4
    const tag = known === WOFF2_OTHER_TAG ? tagAt(bytes, at - 4) : (WOFF2_TAGS[known] ?? '')
    let length = readLength()
    const transform = flags >> 6
    // Outlines are stored in a shorter form unless the flags say otherwise; other tables the other way round.
    if (tag === 'glyf' || tag === 'loca' ? transform !== WOFF2_UNCHANGED : transform !== 0) length = readLength()
    records.set(tag, { offset, length })
    offset += length
  }
  const data = await unpackBrotli(bytes.subarray(at, at + bytes.readUInt32BE(20)), {
    maxOutputLength: UNPACKED_MAX_BYTES,
  })
  return tag => {
    const record = records.get(tag)
    return Promise.resolve(record ? data.subarray(record.offset, record.offset + record.length) : null)
  }
}

const WINDOWS = 3
const MACINTOSH = 1
const ENGLISH = new Set([0x04_09, 0])
const FAMILY = 1
/** Holds the family alone where `FAMILY` has to add the weight. */
const TYPOGRAPHIC_FAMILY = 16

function familyIn(names: Buffer): string {
  let best = { rank: 0, family: '' }
  const strings = names.readUInt16BE(4)
  for (let index = 0; index < names.readUInt16BE(2); index += 1) {
    const at = 6 + index * 12
    const platform = names.readUInt16BE(at)
    const id = names.readUInt16BE(at + 6)
    if ((platform !== WINDOWS && platform !== MACINTOSH) || (id !== FAMILY && id !== TYPOGRAPHIC_FAMILY)) continue
    const rank =
      (id === TYPOGRAPHIC_FAMILY ? 4 : 0) +
      (ENGLISH.has(names.readUInt16BE(at + 4)) ? 2 : 0) +
      (platform === WINDOWS ? 1 : 0)
    if (rank < best.rank) continue
    const start = strings + names.readUInt16BE(at + 10)
    const text = Buffer.from(names.subarray(start, start + names.readUInt16BE(at + 8)))
    best = { rank, family: platform === WINDOWS ? text.swap16().toString('utf16le') : text.toString('latin1') }
  }
  return best.family
    .replaceAll(/["'\\;,{}<>\p{Cc}]/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim()
}

function weightRange(axes: Buffer): string | null {
  const first = axes.readUInt16BE(4)
  for (let index = 0; index < axes.readUInt16BE(8); index += 1) {
    const at = first + index * axes.readUInt16BE(10)
    if (tagAt(axes, at) === 'wght') return `${axes.readUInt16BE(at + 4)} ${axes.readUInt16BE(at + 12)}`
  }
  return null
}

async function tablesOf(bytes: Buffer): Promise<{ extension: FontFile['extension']; tables: Tables } | null> {
  switch (tagAt(bytes, 0)) {
    case '\0\u0001\0\0':
    case 'true':
      return { extension: 'ttf', tables: plainTables(bytes) }
    case 'OTTO':
      return { extension: 'otf', tables: plainTables(bytes) }
    case 'wOFF':
      return { extension: 'woff', tables: woffTables(bytes) }
    case 'wOF2':
      return { extension: 'woff2', tables: await woff2Tables(bytes) }
    default:
      return null
  }
}

/** Null when it is not a font. Rejects when it is a broken one. */
export async function readFontFile(bytes: Buffer): Promise<FontFile | null> {
  const font = await tablesOf(bytes)
  if (!font) return null
  const [names, metrics, axes, head] = await Promise.all(['name', 'OS/2', 'fvar', 'head'].map(tag => font.tables(tag)))
  if (!names || !metrics) throw new Error('The font has no name or no weight')
  const family = familyIn(names)
  if (family === '') throw new Error('The font has no name')
  // Some fonts say it in one of the two places only.
  const italic = (metrics.readUInt16BE(62) & 1) === 1 || (head ? head.readUInt16BE(44) & 2 : 0) !== 0
  return {
    extension: font.extension,
    family,
    weight: (axes && weightRange(axes)) ?? `${Math.min(1000, Math.max(1, metrics.readUInt16BE(4)))}`,
    style: italic ? 'italic' : 'normal',
  }
}
