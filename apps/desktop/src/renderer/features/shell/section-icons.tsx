import type { Section } from '@watchtower/shared/schemas/navigation'
import {
  ArrowLeftRight,
  BarChart3,
  FolderKanban,
  Frame,
  GitPullRequestArrow,
  Layers,
  LayoutDashboard,
  Lightbulb,
  PanelsTopLeft,
  Settings,
  Sparkles,
} from 'lucide-react'
import type { ReactNode } from 'react'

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
  design: <Frame />,
  settings: <Settings />,
}
