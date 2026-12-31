import { Hand } from 'lucide-react'

import type { Tool } from './tool.js'

export const handTool: Tool<'hand'> = {
  id: 'hand',
  label: 'Hand',
  icon: Hand,
  shortcut: 'H',
  cursor: 'grab',
  start: () => ({ press: () => null }),
}
