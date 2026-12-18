import { join } from 'node:path'

import { NodeServices } from '@effect/platform-node'
import { expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

import { promptContextAttachmentIsReferenced } from '@/renderer/features/workspace/prompt/prompt-editor.js'

import { promptAttachmentStore } from './support/prompt-attachments.js'

it.effect('captures local skill aliases and nested command names with their immutable context', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'watchtower-local-invocations-' })
    const root = join(directory, 'repository')
    const skillPath = '.agents/skills/disk-name/SKILL.md'
    const commandPath = '.claude/commands/tools/review.md'
    yield* fs.makeDirectory(join(root, '.agents/skills/disk-name'), { recursive: true })
    yield* fs.makeDirectory(join(root, '.claude/commands/tools'), { recursive: true })
    yield* fs.writeFileString(
      join(root, skillPath),
      '---\nname: custom-review\ndescription: Review changes\n---\nCheck the tests.',
    )
    yield* fs.writeFileString(join(root, commandPath), 'Review the selected tools.')
    const store = yield* promptAttachmentStore(join(directory, 'assets'))
    const skill = yield* store.attach(root, skillPath, 'skill')
    const command = yield* store.attach(root, commandPath, 'command')
    expect(skill.token).toBe('$custom-review')
    expect(command.token).toBe('/tools/review')
    expect(promptContextAttachmentIsReferenced('Please use $custom-review ', skill)).toBe(true)
    expect(promptContextAttachmentIsReferenced('Please use $disk-name ', skill)).toBe(false)
    expect(promptContextAttachmentIsReferenced('/tools/review ', command)).toBe(true)
    expect(promptContextAttachmentIsReferenced('/review ', command)).toBe(false)
    expect((yield* store.resolve([skill]))[0]?.content).toContain('Check the tests.')
    expect((yield* Effect.flip(store.resolve([{ ...skill, token: '$other' }]))).code).toBe('integrity')
  }).pipe(Effect.provide(NodeServices.layer)),
)
