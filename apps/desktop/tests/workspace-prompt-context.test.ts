import { execFileSync } from 'node:child_process'
import { mkdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { NodeServices } from '@effect/platform-node'
import { CommandRunner } from '@watchtower/core/ports/process'
import { FileWriterLive } from '@watchtower/infrastructure/filesystem/file-writer-live'
import { PromptAttachments, PromptAttachmentsLive } from '@watchtower/infrastructure/workspace/prompt-attachments'
import {
  PROMPT_ATTACHMENT_MAX_BYTES,
  type PromptAttachment,
  promptAttachmentsSchema,
} from '@watchtower/shared/schemas/prompt-context'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import {
  attachmentPromptToken,
  commandPromptToken,
  continuePromptList,
  filePromptToken,
  isPathWord,
  limitPromptEdit,
  promptContextAttachmentIsReferenced,
  promptPasteUsesAttachment,
  promptTrigger,
  skillPromptToken,
  visiblePromptAttachments,
} from '@/renderer/features/workspace/prompt/prompt-editor.js'

import { promptAttachmentStore } from './support/prompt-attachments.js'

const io = <A>(run: () => Promise<A>) => Effect.promise(run)

/** A Git checkout and an attachment store in a temporary directory the test's scope removes. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'watchtower-prompt-' })
  const root = join(directory, 'repository')
  yield* fs.makeDirectory(root)
  yield* Effect.sync(() => execFileSync('git', ['init', root], { windowsHide: true, stdio: 'ignore' }))
  return { directory, root, store: yield* promptAttachmentStore(join(directory, 'assets')) }
}).pipe(Effect.provide(NodeServices.layer))

describe('workspace prompt context', () => {
  it.effect('preserves annotation metadata, binds it to the screenshot identity and removes it with its token', () =>
    Effect.gen(function* () {
      const { store } = yield* fixture
      const input = {
        name: 'workspace-screenshot.png',
        mediaType: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=',
        annotation: {
          pageUrl: 'http://localhost:3000/',
          pageTitle: 'Preview',
          comment: 'Fix spacing',
          elementCount: 1,
          regionCount: 0,
          context: 'Selector: #greet',
        },
      }
      const attachment = yield* store.import(input)
      expect(attachment.annotation).toEqual(input.annotation)
      expect((yield* store.resolve([attachment]))[0].annotation).toEqual(input.annotation)
      expect(visiblePromptAttachments([attachment])).toEqual([])
      const token = attachmentPromptToken(attachment)
      expect(token).toContain('[Fix spacing](attachment:')
      expect(promptContextAttachmentIsReferenced(token, attachment)).toBe(true)
      expect(promptContextAttachmentIsReferenced('', attachment)).toBe(false)
      const changed = yield* store.import({ ...input, annotation: { ...input.annotation, comment: 'Other note' } })
      expect(changed.id).not.toBe(attachment.id)
      expect((yield* Effect.flip(store.resolve([{ ...attachment, annotation: changed.annotation }]))).code).toBe(
        'integrity',
      )
    }),
  )

  it.effect('returns nested local skills with bounded descriptions while searching their full metadata', () =>
    Effect.gen(function* () {
      const { root, store } = yield* fixture
      const skillDirectory = join(root, '.agents', 'skills', 'group', 'nested', 'review')
      yield* io(() => mkdir(skillDirectory, { recursive: true }))
      const description = 'Review changes '.repeat(60) + 'unique-search-term'
      yield* io(() =>
        writeFile(
          join(skillDirectory, 'SKILL.md'),
          `---\nname: nested-review\ndescription: ${description}\n---\nInstructions`,
        ),
      )
      const result = yield* store.search(root, 'command', 'unique-search-term')
      expect(result.items).toEqual([
        {
          path: '.agents/skills/group/nested/review/SKILL.md',
          label: 'nested-review',
          kind: 'skill',
          description: description.slice(0, 512),
        },
      ])
    }),
  )

  it.effect('captures content once and validates metadata and bytes on replay', () =>
    Effect.gen(function* () {
      const { root, store, directory } = yield* fixture
      yield* io(() => writeFile(join(root, 'README.md'), 'Original content'))
      const reference = yield* store.attach(root, 'README.md', 'file')
      yield* io(() => writeFile(join(root, 'README.md'), 'New content'))
      const [resolved] = yield* store.resolve([reference])
      expect(resolved).toMatchObject({
        ...reference,
        content: 'Original content',
        source: 'reference',
        mediaType: 'text/plain',
      })
      const localPath = resolved.localPath ?? ''
      expect(yield* io(() => readFile(localPath, 'utf8'))).toBe('Original content')
      // An intact copy is left alone; an edited one is restored from the snapshot.
      const past = new Date('2020-01-01T00:00:00Z')
      yield* io(() => utimes(localPath, past, past))
      yield* store.resolve([reference])
      expect((yield* io(() => stat(localPath))).mtimeMs).toBe(past.getTime())
      yield* io(() => writeFile(localPath, 'Edited by an agent'))
      yield* store.resolve([reference])
      expect(yield* io(() => readFile(localPath, 'utf8'))).toBe('Original content')
      expect((yield* Effect.flip(store.resolve([{ ...reference, name: 'other.md' }]))).code).toBe('integrity')
      const metadata = join(directory, 'assets', `${reference.id}.json`)
      yield* io(() => writeFile(metadata, JSON.stringify({ ...resolved, content: 'Tampered content' })))
      expect((yield* Effect.flip(store.resolve([reference]))).code).toBe('integrity')
    }),
  )

  it.effect('identifies pasted images by their bytes and retains arbitrary local file attachments', () =>
    Effect.gen(function* () {
      const { store } = yield* fixture
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=',
        'base64',
      )
      const image = yield* store.import({ name: 'clipboard.png', mediaType: '', data: png.toString('base64') })
      expect(image.mediaType).toBe('image/png')
      expect(yield* store.preview(image)).toBe(`data:image/png;base64,${png.toString('base64')}`)
      const binary = yield* store.import({
        name: 'binary.bin',
        mediaType: 'application/octet-stream',
        data: Buffer.from([0, 255, 0]).toString('base64'),
      })
      const [resolved] = yield* store.resolve([binary])
      expect(yield* io(() => readFile(resolved.localPath ?? ''))).toEqual(Buffer.from([0, 255, 0]))
      const mismatch = yield* Effect.flip(
        store.import({ name: 'bad.png', mediaType: 'image/png', data: Buffer.from('not an image').toString('base64') }),
      )
      expect(mismatch.code).toBe('format-mismatch')
      expect(mismatch.message).toContain('format')
    }),
  )

  it.effect('searches Git files and project skills, without following references outside the checkout', () =>
    Effect.gen(function* () {
      const { root, directory, store } = yield* fixture
      yield* io(() => writeFile(join(root, '.gitignore'), 'ignored.txt\n'))
      yield* io(() => writeFile(join(root, 'ignored.txt'), 'Ignored'))
      yield* io(() => writeFile(join(root, 'visible.ts'), 'export const value = 1'))
      yield* io(() => mkdir(join(root, '.agents', 'skills', 'review'), { recursive: true }))
      yield* io(() => writeFile(join(root, '.agents', 'skills', 'review', 'SKILL.md'), 'Review this change carefully.'))
      expect((yield* store.search(root, 'file', 'visible')).items[0]).toEqual({
        path: 'visible.ts',
        label: 'visible.ts',
        kind: 'file',
      })
      expect((yield* store.search(root, 'file', 'ignored')).items.map(item => item.path)).not.toContain('ignored.txt')
      const commands = yield* store.search(root, 'command', 'review')
      expect(commands.items).toEqual([{ path: '.agents/skills/review/SKILL.md', label: 'review', kind: 'skill' }])
      const skill = yield* store.attach(root, commands.items[0].path, 'skill')
      expect(skill.token).toBe('$review')
      expect((yield* store.resolve([skill]))[0].content).toBe('Review this change carefully.')
      expect((yield* Effect.flip(store.attach(root, 'visible.ts', 'command'))).code).toBe('command-unavailable')
      yield* io(() => writeFile(join(directory, 'outside.txt'), 'Outside'))
      expect((yield* Effect.flip(store.attach(root, '../outside.txt', 'file'))).code).toBe('outside-checkout')
      expect((yield* Effect.flip(store.attach(root, join(directory, 'outside.txt'), 'file'))).code).toBe(
        'outside-checkout',
      )
      const outsideDirectory = join(directory, 'outside')
      yield* io(() => mkdir(outsideDirectory))
      yield* io(() => writeFile(join(outsideDirectory, 'secret.txt'), 'Outside via link'))
      yield* io(() =>
        symlink(outsideDirectory, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'),
      )
      expect((yield* Effect.flip(store.attach(root, 'linked/secret.txt', 'file'))).code).toBe('outside-checkout')
      expect((yield* Effect.flip(store.attach(root, 'linked/', 'file'))).code).toBe('outside-checkout')
    }),
  )

  it.effect('lists a checkout folder reference through Git', () =>
    Effect.gen(function* () {
      const { root, store } = yield* fixture
      yield* io(() => mkdir(join(root, 'src')))
      yield* io(() => writeFile(join(root, 'src', 'a.ts'), 'export {}'))
      yield* io(() => writeFile(join(root, 'src', 'b.ts'), 'export {}'))
      const folder = yield* store.attach(root, 'src/', 'file')
      expect(folder).toMatchObject({ name: 'src/', source: 'reference', mediaType: 'text/plain' })
      const [resolved] = yield* store.resolve([folder])
      expect(resolved.content).toBe(
        'Directory reference "src/" in the selected checkout. Inspect files using your tools.\nsrc/a.ts\nsrc/b.ts',
      )
    }),
  )

  it.effect('fails a folder reference whose Git listing exceeds 1 MiB instead of buffering it', () =>
    Effect.gen(function* () {
      const { directory, root } = yield* fixture
      yield* io(() => mkdir(join(root, 'huge')))
      const chunk = new Uint8Array(512 * 1024).fill(97)
      let chunksRead = 0
      const runner = CommandRunner.layerWithRunner(
        () => Effect.die('unused'),
        () =>
          Effect.succeed({
            pid: -1,
            exitCode: Effect.succeed(0),
            isRunning: Effect.succeed(true),
            // An endless listing: only the cap can end the read.
            stdout: Stream.fromEffectRepeat(Effect.sync(() => (chunksRead++, chunk))),
            stderr: Stream.empty,
            all: Stream.empty,
            kill: Effect.void,
          }),
      )
      const store = yield* Effect.provide(
        Effect.gen(function* () {
          return yield* PromptAttachments
        }),
        PromptAttachmentsLive(join(directory, 'capped')).pipe(
          Layer.provide(Layer.mergeAll(FileWriterLive, runner)),
          Layer.provide(NodeServices.layer),
        ),
      )
      const error = yield* Effect.flip(store.attach(root, 'huge/', 'file'))
      expect(error.code).toBe('io')
      expect(chunksRead).toBe(3)
    }),
  )

  it.effect('returns all matching local skills for the ACP fallback menu', () =>
    Effect.gen(function* () {
      const { root, store } = yield* fixture
      const skillsRoot = join(root, '.agents', 'skills')
      for (let index = 0; index < 40; index += 1) {
        const name = `skill-${index}`
        const path = join(skillsRoot, name)
        yield* io(() => mkdir(path, { recursive: true }))
        yield* io(() => writeFile(join(path, 'SKILL.md'), `Instructions for ${name}.`))
      }

      const result = yield* store.search(root, 'command', '')

      expect(result.items).toHaveLength(40)
      expect(result.truncated).toBe(false)
    }),
  )

  it.effect('bounds individual and aggregate attachments before a native turn can start', () =>
    Effect.gen(function* () {
      const { store } = yield* fixture
      const oversized = yield* Effect.flip(
        store.import({
          name: 'oversized',
          mediaType: '',
          data: Buffer.alloc(PROMPT_ATTACHMENT_MAX_BYTES + 1).toString('base64'),
        }),
      )
      expect(oversized.code).toBe('too-large')
      expect(oversized.message).toContain('4 MiB')
      const attachment = yield* store.import({
        name: 'file.txt',
        mediaType: '',
        data: Buffer.from('test').toString('base64'),
      })
      expect(Schema.is(promptAttachmentsSchema)(Array.from({ length: 9 }, () => attachment))).toBe(false)
      expect(
        Schema.is(promptAttachmentsSchema)([{ ...attachment, size: PROMPT_ATTACHMENT_MAX_BYTES }, attachment]),
      ).toBe(false)
    }),
  )
})

describe('prompt editing', () => {
  it('finds @ file, / command and $ skill triggers at the caret, without interpreting money, paths or URLs as references', () => {
    expect(promptTrigger('Read @src/fi after', 12)).toEqual({ kind: 'file', query: 'src/fi', start: 5, end: 12 })
    expect(promptTrigger('/review', 7)).toEqual({ kind: 'command', query: 'review', start: 0, end: 7 })
    expect(promptTrigger('/model opus', 11)).toEqual({
      kind: 'command',
      query: 'model',
      start: 0,
      end: 11,
      modelQuery: 'opus',
    })
    expect(promptTrigger('Review #42 now', 10)).toEqual({ kind: 'pullRequest', query: '42', start: 7, end: 10 })
    expect(promptTrigger('Fixed in (#4', 12)).toEqual({ kind: 'pullRequest', query: '4', start: 10, end: 12 })
    expect(promptTrigger('see (#', 6)).toEqual({ kind: 'pullRequest', query: '', start: 5, end: 6 })
    expect(promptTrigger('issue#4', 7)).toBeNull()
    expect(promptTrigger('try $review now', 11)).toEqual({ kind: 'skill', query: 'review', start: 4, end: 11 })
    expect(promptTrigger('$', 1)).toEqual({ kind: 'skill', query: '', start: 0, end: 1 })
    expect(promptTrigger('try €review now', 'try €review'.length)).toEqual({
      kind: 'skill',
      query: 'review',
      start: 'try '.length,
      end: 'try €review'.length,
    })
    expect(promptTrigger('user@example.com', 16)).toBeNull()
    expect(promptTrigger('https://example.com', 19)).toBeNull()
    expect(promptTrigger('/src/foo', 8)).toBeNull()
    expect(promptTrigger('I paid $5 and', 9)).toBeNull()
    expect(promptTrigger('worth $10k. later', 11)).toBeNull()
    expect(promptTrigger('set $3,50 aside', 9)).toBeNull()
    expect(promptTrigger('€9.99', '€9.99'.length)).toBeNull()
    expect(promptTrigger('line\n/read this', 9)).toEqual({ kind: 'command', query: 'rea', start: 5, end: 9 })
    // The second slash is scanned past the caret, so a half-typed path never opens the command menu.
    expect(isPathWord('/runs/12', 0, 5)).toBe(true)
    expect(isPathWord('/runs and more', 0, 5)).toBe(false)
    expect(promptTrigger('note $a/b', 9)).toEqual({ kind: 'skill', query: 'a/b', start: 5, end: 9 })
    expect(skillPromptToken('.agents/skills/review/SKILL.md')).toBe('$review ')
    expect(skillPromptToken('.agents\\skills\\repair\\SKILL.md')).toBe('$repair ')
    expect(filePromptToken('README.md')).toBe('[README.md](README.md) ')
    expect(filePromptToken('new name with spaces/a (1).md')).toBe(
      '[a (1).md](new%20name%20with%20spaces/a%20%281%29.md) ',
    )
    expect(filePromptToken('src/lib/')).toBe('[lib/](src/lib/) ')
  })

  it('keeps selected skills and commands inline and removes their context when their token is deleted', () => {
    const skill: PromptAttachment = {
      id: 'a'.repeat(64),
      name: '.agents/skills/review/SKILL.md',
      mediaType: 'text/plain',
      size: 0,
      source: 'skill',
    }
    const command: PromptAttachment = {
      id: 'b'.repeat(64),
      name: '.claude/commands/review.md',
      mediaType: 'text/plain',
      size: 0,
      source: 'command',
    }
    const file: PromptAttachment = {
      id: 'c'.repeat(64),
      name: 'notes.txt',
      mediaType: 'text/plain',
      size: 0,
      source: 'file',
    }
    const image: PromptAttachment = {
      id: 'e'.repeat(64),
      name: 'photo.png',
      mediaType: 'image/png',
      size: 10,
      source: 'file',
    }
    const reference: PromptAttachment = {
      id: 'd'.repeat(64),
      name: 'README.md',
      mediaType: 'text/plain',
      size: 0,
      source: 'reference',
    }

    expect(commandPromptToken(command.name)).toBe('/review ')
    expect(commandPromptToken('.agents/commands/tools/review.md')).toBe('/tools/review ')
    expect(promptContextAttachmentIsReferenced('[README.md](README.md) ', reference)).toBe(true)
    expect(promptContextAttachmentIsReferenced('[README.md](README.md)', reference)).toBe(true)
    expect(promptContextAttachmentIsReferenced('README.md', reference)).toBe(false)
    expect(promptContextAttachmentIsReferenced('$review ', skill)).toBe(true)
    expect(promptContextAttachmentIsReferenced('$review', skill)).toBe(true)
    expect(promptContextAttachmentIsReferenced('$custom-review ', { ...skill, token: '$custom-review' })).toBe(true)
    expect(promptContextAttachmentIsReferenced('review this', skill)).toBe(false)
    expect(promptContextAttachmentIsReferenced('/review this', command)).toBe(true)
    expect(
      promptContextAttachmentIsReferenced('/tools/review this', {
        ...command,
        token: '/tools/review',
      }),
    ).toBe(true)
    expect(attachmentPromptToken(file)).toBe(`[notes.txt](attachment:${file.id}) `)
    expect(promptContextAttachmentIsReferenced(attachmentPromptToken(file), file)).toBe(true)
    expect(promptContextAttachmentIsReferenced('Review it', file)).toBe(false)
    expect(promptContextAttachmentIsReferenced('Review it', image)).toBe(false)
    expect(promptContextAttachmentIsReferenced(attachmentPromptToken(image), image)).toBe(true)
    expect(promptContextAttachmentIsReferenced(attachmentPromptToken(image).trim(), image)).toBe(true)
    expect(promptContextAttachmentIsReferenced('review this', command)).toBe(false)
    expect(visiblePromptAttachments([skill, command, file, image, reference])).toEqual([image])
  })

  it('continues ordered and task lists and exits an empty list without losing the following text', () => {
    expect(continuePromptList('9. First', 8, 8)).toEqual({ value: '9. First\n10. ', caret: 13 })
    expect(continuePromptList('- [x] Done', 10, 10)).toEqual({ value: '- [x] Done\n- [ ] ', caret: 17 })
    expect(continuePromptList('Title\n- \nFooter', 8, 8)).toEqual({ value: 'Title\n\nFooter', caret: 6 })
    expect(continuePromptList('An ordinary sentence', 20, 20)).toBeNull()
  })

  it('limits inserted prompt text while preserving the surrounding selection', () => {
    expect(limitPromptEdit('abcdef', 'abWXYZef', 6, 6)).toEqual({ value: 'abWXef', cursor: 4 })
    expect(limitPromptEdit('hello', 'hello!', 6, 5)).toEqual({ value: 'hello', cursor: 5 })
    expect(limitPromptEdit('hello', 'hello', 5, 5)).toEqual({ value: 'hello', cursor: 5 })
  })

  it('attaches large or over-limit pastes unless the user requests editable text', () => {
    expect(promptPasteUsesAttachment('', 'x'.repeat(32 * 1024), 0, 0, 200_000)).toBe(true)
    expect(promptPasteUsesAttachment('abc', 'xy', 1, 2, 4)).toBe(false)
    expect(promptPasteUsesAttachment('abc', 'xy', 1, 2, 4, true)).toBe(false)
    expect(promptPasteUsesAttachment('abc', 'xyz', 1, 2, 3)).toBe(true)
  })
})
