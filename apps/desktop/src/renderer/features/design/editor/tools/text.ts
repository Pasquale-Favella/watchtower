import { Type } from 'lucide-react'

import { KEY } from '../document.js'
import { drawGesture, insertLayer } from './draw.js'
import { toLocal, type Tool } from './tool.js'

export const textTool: Tool<'text'> = {
  id: 'text',
  label: 'Text',
  icon: Type,
  shortcut: 'T',
  cursor: 'text',
  start: bench => ({
    press: ({ screen, point }) => {
      if (!screen) return null
      bench.editor.open(screen)
      return drawGesture(bench, point, box => {
        const { x, y } = toLocal(screen, box ?? point)
        const width = box ? `width:${box.width}px` : 'white-space:nowrap'
        const key = insertLayer(
          bench,
          screen,
          'Added text',
          (place, id) => `<div ${KEY}="${id}" style="${place};${width};font-size:16px;line-height:1.4">Text</div>`,
          { x: Math.round(x), y: Math.round(y) },
        )
        bench.use('select')
        if (key) bench.editText({ screenId: screen.id, key })
      })
    },
  }),
}
