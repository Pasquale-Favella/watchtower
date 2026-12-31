import { DesignRpcError } from '@watchtower/shared/rpc/design'
import {
  type AddedDesignFile,
  DESIGN_FILE_MAX_BYTES,
  designFileReference,
} from '@watchtower/shared/schemas/design-file'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'

import type { Size } from './camera.js'
import { addFileAtom } from './design-atoms.js'

const addFileCommand = isolatedCommand(addFileAtom)
/** How many files are on their way. */
export const addingFilesAtom = addFileCommand.inFlightAtom

/** Shown as it is to the user. */
class FileProblem extends Error {}

const readAsAddress = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(reader.error ?? new Error('The file could not be read.')))
    reader.readAsDataURL(file)
  })

export async function addFile(registry: AtomRegistry, file: Blob): Promise<AddedDesignFile> {
  if (file.size > DESIGN_FILE_MAX_BYTES)
    throw new FileProblem(`It is larger than ${DESIGN_FILE_MAX_BYTES / 1024 / 1024} MB.`)
  const address = await readAsAddress(file)
  return addFileCommand.run(registry, { data: address.slice(address.indexOf(',') + 1) })
}

export const fileProblem = (cause: unknown): string =>
  cause instanceof FileProblem || cause instanceof DesignRpcError
    ? cause.message
    : DesignRpcError.of('unsupported-file').message

const SIDE_MAX = 4096
const QUALITY = 0.9
const SHRINK = 0.75
/** Formats that are kept as they are. A browser reads more, which are written anew. */
const KEPT = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml'])

const drawnAs = (image: HTMLImageElement, { width, height }: Size): Promise<Blob> => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('The image could not be drawn.'))),
      'image/webp',
      QUALITY,
    )
  })
}

async function decoded(file: File): Promise<HTMLImageElement> {
  const address = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = address
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(address)
  }
}

export interface AddedImage extends Size {
  /** What a screen writes to show it. */
  readonly source: string
}

/** Keeps a picture on disk, smaller when it is huge. Rejects when the file is not an image. */
export async function addImage(registry: AtomRegistry, file: File): Promise<AddedImage> {
  const image = await decoded(file)
  const size = { width: image.naturalWidth || 300, height: image.naturalHeight || 300 }
  let scale = file.type === 'image/svg+xml' ? 1 : Math.min(1, SIDE_MAX / Math.max(size.width, size.height))
  let blob: Blob = file
  if (scale < 1 || !KEPT.has(file.type) || file.size > DESIGN_FILE_MAX_BYTES)
    do {
      blob = await drawnAs(image, { width: size.width * scale, height: size.height * scale })
      scale *= SHRINK
    } while (blob.size > DESIGN_FILE_MAX_BYTES)
  const { name } = await addFile(registry, blob)
  return { ...size, source: designFileReference(name) }
}

/** Empty when the user closes the file window. */
const pickFiles = (accept: string, multiple: boolean): Promise<readonly File[]> =>
  new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.addEventListener('change', () => resolve([...(input.files ?? [])]))
    input.addEventListener('cancel', () => resolve([]))
    input.click()
  })

export const pickImageFile = async (): Promise<File | null> => (await pickFiles('image/*', false))[0] ?? null
export const pickFontFiles = (): Promise<readonly File[]> => pickFiles('.woff2,.woff,.ttf,.otf', true)
