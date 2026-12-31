import type { Size } from '../camera.js'

export interface PickedImage extends Size {
  /** A `data:` address, because a screen may not load anything from elsewhere. */
  readonly source: string
}

const SIDE_MAX = 1600
/** Of the encoded image; a screen holds up to 900 kB in all. */
const SOURCE_MAX_CHARS = 300_000
const QUALITY = 0.85
const SHRINK = 0.75

const isSvg = (file: File): boolean => file.type === 'image/svg+xml'

const readAsAddress = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(reader.error ?? new Error('The file could not be read.')))
    reader.readAsDataURL(file)
  })

/** Shrinks a picture until it fits a screen. Rejects when the file is not an image. */
export async function readImage(file: File): Promise<PickedImage> {
  const address = await readAsAddress(file)
  const image = new Image()
  image.src = address
  await image.decode()
  const natural = { width: image.naturalWidth || 300, height: image.naturalHeight || 300 }
  if (address.length <= SOURCE_MAX_CHARS && (isSvg(file) || Math.max(natural.width, natural.height) <= SIDE_MAX))
    return { ...natural, source: address }
  const canvas = document.createElement('canvas')
  let scale = Math.min(1, SIDE_MAX / Math.max(natural.width, natural.height))
  let source: string
  do {
    canvas.width = Math.max(1, Math.round(natural.width * scale))
    canvas.height = Math.max(1, Math.round(natural.height * scale))
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
    source = canvas.toDataURL('image/webp', QUALITY)
    scale *= SHRINK
  } while (source.length > SOURCE_MAX_CHARS)
  return { ...natural, source }
}

/** Resolves to null when the user closes the file window. */
export const pickImageFile = (): Promise<File | null> =>
  new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null))
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
