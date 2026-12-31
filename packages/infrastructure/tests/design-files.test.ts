import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, deflateSync } from 'node:zlib'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { FileWriterLive } from '../src/filesystem/file-writer-live.js'
import { DesignFiles } from '../src/workspace/design-files.js'

const u16 = (...values: number[]) => Buffer.concat(values.map(value => Buffer.from([value >> 8, value & 255])))
const u32 = (...values: number[]) => u16(...values.flatMap(value => [value >>> 16, value & 0xff_ff]))
const utf16 = (text: string) => Buffer.from(text, 'utf16le').swap16()

function nameTable(names: readonly (readonly [id: number, text: string])[]): Buffer {
  const texts = names.map(([, text]) => utf16(text))
  let offset = 0
  const records = names.map(([id], index) => {
    const length = texts[index]?.length ?? 0
    const record = u16(3, 1, 0x04_09, id, length, offset)
    offset += length
    return record
  })
  return Buffer.concat([u16(0, names.length, 6 + names.length * 12), ...records, ...texts])
}
const metrics = (weight: number, italic: boolean) =>
  Buffer.concat([u16(4, 0, weight), Buffer.alloc(56), u16(italic ? 1 : 0), Buffer.alloc(14)])
const weightAxis = Buffer.concat([
  u16(1, 0, 16, 2, 1, 20, 0, 0),
  Buffer.from('wght'),
  u16(100, 0, 400, 0, 900, 0, 0, 256),
])

type Tables = Readonly<Record<string, Buffer>>
function ttf(tables: Tables): Buffer {
  const entries = Object.entries(tables)
  let offset = 12 + entries.length * 16
  const directory = entries.map(([tag, data]) => {
    const entry = Buffer.concat([Buffer.from(tag), u32(0, offset, data.length)])
    offset += data.length
    return entry
  })
  return Buffer.concat([u32(0x1_00_00), u16(entries.length, 0, 0, 0), ...directory, ...Object.values(tables)])
}
function woff(tables: Tables): Buffer {
  const entries = Object.entries(tables)
  const packed = entries
    .map(([, data]) => deflateSync(data))
    .map((data, index) => {
      const plain = entries[index]?.[1] ?? data
      return data.length < plain.length ? data : plain
    })
  let offset = 44 + entries.length * 20
  const directory = entries.map(([tag, data], index) => {
    const length = packed[index]?.length ?? 0
    const entry = Buffer.concat([Buffer.from(tag), u32(offset, length, data.length, 0)])
    offset += length
    return entry
  })
  return Buffer.concat([
    Buffer.from('wOFF'),
    Buffer.alloc(8),
    u16(entries.length),
    Buffer.alloc(30),
    ...directory,
    ...packed,
  ])
}
const WOFF2_FLAGS: Readonly<Record<string, number>> = { name: 5, 'OS/2': 6, glyf: 10, fvar: 47 }
function woff2(tables: Tables): Buffer {
  const length = (value: number) => Buffer.from(value < 128 ? [value] : [128 | (value >> 7), value & 127])
  const directory = Object.entries(tables).map(([tag, data]) =>
    Buffer.concat([
      Buffer.from([WOFF2_FLAGS[tag] ?? 0]),
      // Outlines take another size once they are transformed, and that is the one that counts.
      ...(tag === 'glyf' ? [length(9999)] : []),
      length(data.length),
    ]),
  )
  const data = brotliCompressSync(Buffer.concat(Object.values(tables)))
  return Buffer.concat([
    ...[Buffer.from('wOF2'), Buffer.alloc(8), u16(directory.length), Buffer.alloc(6), u32(data.length)],
    ...[Buffer.alloc(24), ...directory, data],
  ])
}

const bold = {
  glyf: Buffer.alloc(300, 7),
  'OS/2': metrics(700, true),
  name: nameTable([
    [1, 'Brand Sans Bold'],
    [16, 'Brand "Sans"'],
  ]),
}
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(20)])

const withFiles = <A, E>(use: (files: DesignFiles['Service'], directory: string) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), 'watchtower-design-files-'))),
    directory =>
      Effect.flatMap(DesignFiles, files => use(files, directory)).pipe(
        Effect.provide(
          DesignFiles.layer(directory).pipe(Layer.provide(FileWriterLive), Layer.provide(NodeFileSystem.layer)),
        ),
      ),
    directory => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  )

describe('design files', () => {
  it.live('keeps the same image once, named by what it is and not by what it is called', () =>
    withFiles((files, directory) =>
      Effect.gen(function* () {
        const { name, font } = yield* files.add(png)
        expect(name).toMatch(/^[0-9a-f]{64}\.png$/)
        expect(font).toBeNull()
        expect((yield* files.add(png)).name).toBe(name)
        expect(readdirSync(directory)).toEqual([name])
        expect(Buffer.from(yield* files.read(name)).equals(png)).toBe(true)
        expect((yield* files.add(Buffer.from('<?xml version="1.0"?>\n<!-- a --><svg/>'))).name).toMatch(/\.svg$/)
      }),
    ),
  )

  it.live('reads the family, weight and style from every kind of font', () =>
    withFiles(files =>
      Effect.gen(function* () {
        for (const [extension, file] of [
          ['ttf', ttf(bold)],
          ['woff', woff(bold)],
          ['woff2', woff2(bold)],
        ] as const) {
          const { name, font } = yield* files.add(file)
          expect(name.endsWith(`.${extension}`)).toBe(true)
          expect(font).toEqual({ family: 'Brand Sans', face: { file: name, weight: '700', style: 'italic' } })
        }
        const variable = { fvar: weightAxis, 'OS/2': metrics(400, false), name: nameTable([[1, 'Range']]) }
        expect((yield* files.add(woff2(variable))).font?.face).toMatchObject({ weight: '100 900', style: 'normal' })
      }),
    ),
  )

  it.live('refuses what is neither an image nor a whole font', () =>
    withFiles((files, directory) =>
      Effect.gen(function* () {
        const refused = [
          Buffer.from('<html><svg></svg></html>'),
          Buffer.alloc(0),
          ttf(bold).subarray(0, 40),
          woff2(bold).subarray(0, 80),
        ]
        for (const file of refused) expect((yield* Effect.flip(files.add(file))).code).toBe('unsupported')
        expect(readdirSync(directory)).toEqual([])
        expect((yield* Effect.flip(files.read(`${'0'.repeat(64)}.png`))).code).toBe('not-found')
      }),
    ),
  )
})
