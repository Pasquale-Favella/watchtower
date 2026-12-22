import claude from './claude.js'
import cline from './cline.js'
import codex from './codex.js'
import copilot from './copilot.js'
import cursor from './cursor.js'
import droid from './droid.js'
import gemini from './gemini.js'
import goose from './goose.js'
import grok from './grok.js'
import kiloCode from './kilo-code.js'
import kimi from './kimi.js'
import opencode from './opencode.js'
import pi from './pi.js'
import qwen from './qwen.js'
import type { HarnessSpec } from './types.js'

export const harnessSpecs: readonly HarnessSpec[] = [
  claude,
  codex,
  opencode,
  grok,
  gemini,
  goose,
  qwen,
  kimi,
  copilot,
  cline,
  kiloCode,
  cursor,
  droid,
  pi,
]

export {
  type AcpAdapter,
  type AcpMcpServer,
  type DirectAdapter,
  type HarnessAdapter,
  type HarnessSpec,
} from './types.js'
