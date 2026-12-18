import type { ExternalEditorIcon } from '@watchtower/shared/schemas/external-editors'
import { AppWindow } from 'lucide-react'
import type { ComponentType } from 'react'
import type { IconBaseProps } from 'react-icons'
import {
  SiClion,
  SiCursor,
  SiDatagrip,
  SiGoland,
  SiIntellijidea,
  SiJetbrains,
  SiNotepadplusplus,
  SiPhpstorm,
  SiPycharm,
  SiRider,
  SiRubymine,
  SiSublimetext,
  SiVscodium,
  SiWebstorm,
  SiWindsurf,
  SiXcode,
  SiZedindustries,
} from 'react-icons/si'
import { VscVscode, VscVscodeInsiders } from 'react-icons/vsc'

import { cn } from '@/renderer/platform/lib/utils'

/** Brand marks in `currentColor` (Simple Icons and the VS Code codicons via react-icons, as the harness icons). */
const EDITOR_GLYPHS: Record<ExternalEditorIcon, ComponentType<IconBaseProps>> = {
  vscode: VscVscode,
  'vscode-insiders': VscVscodeInsiders,
  cursor: SiCursor,
  windsurf: SiWindsurf,
  vscodium: SiVscodium,
  zed: SiZedindustries,
  'sublime-text': SiSublimetext,
  'intellij-idea': SiIntellijidea,
  webstorm: SiWebstorm,
  pycharm: SiPycharm,
  goland: SiGoland,
  phpstorm: SiPhpstorm,
  rider: SiRider,
  clion: SiClion,
  rubymine: SiRubymine,
  datagrip: SiDatagrip,
  jetbrains: SiJetbrains,
  xcode: SiXcode,
  'notepad-plus-plus': SiNotepadplusplus,
}

/** The mark of a code editor, or a generic app window for the system default app. */
export function EditorIcon({
  icon,
  className,
}: {
  readonly icon: ExternalEditorIcon | 'system'
  readonly className?: string | undefined
}): React.JSX.Element {
  if (icon === 'system') return <AppWindow aria-hidden className={cn('size-3.5', className)} />
  const Glyph = EDITOR_GLYPHS[icon]
  return <Glyph aria-hidden data-editor-icon={icon} className={cn('size-3.5 shrink-0', className)} />
}
