import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { afterEach, beforeEach } from 'vitest'

import { saveSkill, SaveSkillError } from '../src/core/application/commands/save-skill.js'
import { FileWriterLive } from '../src/infrastructure/filesystem/file-writer-live.js'
import { describe, expect, it } from './support/effect.js'

const writer = FileWriterLive.pipe(Layer.provide(NodeFileSystem.layer))

let tempDir = ''
beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'watchtower-save-skill-'))
})
afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('saveSkill', () => {
  it.effect('creates nested parent directories before writing the skill file atomically', () =>
    Effect.gen(function* () {
      const target = join(tempDir, '.agents', 'skills', 'nested-skill', 'SKILL.md')
      const content = '# Nested skill\n\nSaved from the draft board.\n'

      expect(yield* saveSkill(target, content)).toBe(target)
      expect(readFileSync(target, 'utf8')).toBe(content)
      expect(readdirSync(dirname(target))).toEqual(['SKILL.md'])
    }).pipe(Effect.provide(writer)),
  )

  it.effect('replaces an existing skill file', () =>
    Effect.gen(function* () {
      const target = join(tempDir, 'SKILL.md')
      writeFileSync(target, '# Old')

      yield* saveSkill(target, '# New')
      expect(readFileSync(target, 'utf8')).toBe('# New')
      expect(readdirSync(tempDir)).toEqual(['SKILL.md'])
    }).pipe(Effect.provide(writer)),
  )

  it.effect('keeps filesystem failures typed and preserves the original message', () =>
    Effect.gen(function* () {
      const parentFile = join(tempDir, 'not-a-directory')
      writeFileSync(parentFile, 'file blocks the requested directory')
      const target = join(parentFile, 'SKILL.md')
      const expectedMessage = yield* Effect.promise(() =>
        mkdir(dirname(target), { recursive: true }).then(
          () => '',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
      )

      const error = yield* Effect.flip(saveSkill(target, '# Skill'))
      expect(error).toBeInstanceOf(SaveSkillError)
      expect(error.message).toBe(expectedMessage)
    }).pipe(Effect.provide(writer)),
  )
})
