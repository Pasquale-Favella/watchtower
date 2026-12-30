import { ImagePlus } from 'lucide-react'

import { KEY, NAME } from '../document.js'
import { insertLayer } from './draw.js'
import { toLocal, type Tool } from './tool.js'

/** Of the screen, so a photo does not cover it. */
const PLACED_SHARE = 0.6

export const imageTool: Tool<'image'> = {
  id: 'image',
  label: 'Image',
  icon: ImagePlus,
  shortcut: 'I',
  cursor: 'copy',
  start: bench => ({
    press: ({ screen, point }) => {
      if (!screen) return null
      bench.editor.open(screen)
      return {
        move: () => undefined,
        cancel: () => undefined,
        end: () => {
          bench.use('select')
          void bench.pickImage().then(image => {
            if (!image) return
            const scale = Math.min(
              1,
              (screen.width * PLACED_SHARE) / image.width,
              (screen.height * PLACED_SHARE) / image.height,
            )
            const [width, height] = [Math.round(image.width * scale), Math.round(image.height * scale)]
            const { x, y } = toLocal(screen, point)
            insertLayer(
              bench,
              screen,
              'Added an image',
              (place, key) =>
                `<img ${KEY}="${key}" ${NAME}="Image" alt="" src="${image.source}" style="${place};width:${width}px;height:${height}px;object-fit:cover">`,
              { x: Math.round(x - width / 2), y: Math.round(y - height / 2) },
            )
          })
        },
      }
    },
  }),
}
