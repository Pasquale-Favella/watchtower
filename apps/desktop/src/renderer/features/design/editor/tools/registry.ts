import { ellipseTool, frameTool, rectangleTool } from './draw.js'
import { handTool } from './hand.js'
import { imageTool } from './image.js'
import { penTool } from './pen.js'
import { selectTool } from './select.js'
import { textTool } from './text.js'

export const TOOLS = [
  selectTool,
  handTool,
  frameTool,
  rectangleTool,
  ellipseTool,
  penTool,
  textTool,
  imageTool,
] as const
export type ToolId = 'select' | 'hand' | 'frame' | 'rectangle' | 'ellipse' | 'pen' | 'text' | 'image'

export const toolOf = (id: ToolId) => TOOLS.find(tool => tool.id === id) ?? selectTool
