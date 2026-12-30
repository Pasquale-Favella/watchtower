import type { Section } from '@watchtower/shared/schemas/navigation'
import {
  ArrowLeftRight,
  BarChart3,
  CalendarClock,
  FolderKanban,
  GitPullRequestArrow,
  Layers,
  LayoutDashboard,
  Lightbulb,
  PanelsTopLeft,
  Settings,
  Sparkles,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { WatchtowerMascot } from '@/renderer/components/mascot/WatchtowerMascot'

/** Leaf module, so headless tests can import it without the router-bound sidebar tree. */
export const SECTION_ICONS: Record<Section, ReactNode> = {
  overview: <LayoutDashboard />,
  workspace: <FolderKanban />,
  sessions: <PanelsTopLeft />,
  pullRequests: <GitPullRequestArrow />,
  spend: <BarChart3 />,
  optimize: <Lightbulb />,
  models: <Layers />,
  compare: <ArrowLeftRight />,
  coachSkills: <Sparkles />,
  director: <WatchtowerMascot mood="idle" character="director" />,
  automations: <CalendarClock />,
  settings: <Settings />,
}
