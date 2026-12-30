import type { OnboardingStep } from '@watchtower/shared/schemas/renderer'
import {
  ArrowLeftRight,
  BadgeCheck,
  BarChart3,
  Bot,
  ChartNoAxesCombined,
  FileDiff,
  Flame,
  FolderGit2,
  Frame,
  GitPullRequestArrow,
  Layers,
  LayoutDashboard,
  Lightbulb,
  PanelsTopLeft,
  Settings,
  Sparkles,
  SquareTerminal,
} from 'lucide-react'

import type { Preferences } from '@/renderer/platform/lib/preferences'
import type { AppVertical } from '@/renderer/platform/navigation'
export type { OnboardingStep }

export const ONBOARDING_KEY = 'watchtower:onboarded'

/**
 * One tour per vertical, shown the first time the user lands on it (ADR 0012). No consent step: there is no telemetry.
 */
export const ONBOARDING_TOURS: Readonly<Record<AppVertical, readonly OnboardingStep[]>> = {
  workspace: [
    {
      id: 'welcome',
      title: 'Every coding agent. One workspace.',
      body: 'Run Claude Code, Codex, Gemini CLI and more agents on your local projects, review what they change, and keep every chat in one place — all of it local.',
      icon: Flame,
    },
    {
      id: 'projects',
      title: 'Projects and chats',
      body: 'Add a local folder as a project and start chats in it. The sidebar lists the chats of every project grouped by status, so you see at a glance which agent is waiting for you.',
      icon: FolderGit2,
    },
    {
      id: 'agents',
      title: 'Any agent, any time',
      body: 'Pick an agent, model, mode and access level for each chat. Switch agents mid-conversation and the next one receives a summary of the history so far.',
      icon: Bot,
    },
    {
      id: 'tools',
      title: 'Terminals and browser',
      body: "Shells open in the chat's checkout and keep running when you switch chats. Open your dev server in the built-in browser, annotate it, and let the agent drive the same tabs.",
      icon: SquareTerminal,
    },
    {
      id: 'review',
      title: 'Review before you trust',
      body: 'Browse and edit files, review working-tree, staged, branch or commit diffs, leave inline notes for the agent, then stage and commit.',
      icon: FileDiff,
    },
    {
      id: 'pullRequests',
      title: 'Pull requests',
      body: 'Create, review, comment on and merge GitHub pull requests and check their CI without leaving the app, through your signed-in gh CLI.',
      icon: GitPullRequestArrow,
    },
    {
      id: 'analytics',
      title: 'Analytics',
      body: 'Switch to Analytics from the sidebar to see what every session costs, across 30+ agents, read from files already on this machine.',
      icon: ChartNoAxesCombined,
    },
  ],
  analytics: [
    {
      id: 'welcome',
      title: 'Every agent. One dashboard.',
      body: 'Claude Code, Codex, Cursor, Copilot and 30+ more: cost, sessions, models and efficiency, side by side — read entirely from files already on this machine.',
      icon: Flame,
    },
    {
      id: 'overview',
      title: 'Overview',
      body: 'Cost, calls and session KPIs at a glance, with a daily chart, top models and activities, and efficiency signals like cache hits and retry tax.',
      icon: LayoutDashboard,
    },
    {
      id: 'sessions',
      title: 'Sessions',
      body: 'Every working session, searchable and filterable by project, provider and model. Click any row to drill into its full turn-by-turn timeline.',
      icon: PanelsTopLeft,
    },
    {
      id: 'pullRequests',
      title: 'Pull requests',
      body: 'Spend attributed to each PR, turn by turn from real git history — so the cost of shipped work is trustworthy.',
      icon: GitPullRequestArrow,
    },
    {
      id: 'spend',
      title: 'Spend',
      body: 'Daily spend stacked by model and project, plus a Sankey flow showing where money moves from models to projects.',
      icon: BarChart3,
    },
    {
      id: 'optimize',
      title: 'Optimize',
      body: 'Review usage patterns, delivery evidence and suggested fixes. Findings explain their assumptions and associated spend. Copy suggestions for review without changing your setup.',
      icon: Lightbulb,
    },
    {
      id: 'models',
      title: 'Models',
      body: 'Cost, tokens and calls per model, broken down by task and audited down to the token. Unpriced models get an inline quick-add pricing affordance.',
      icon: Layers,
    },
    {
      id: 'compare',
      title: 'Compare',
      body: 'Pick two models and see one-shot rate, retry rate, cost per call and cache-hit rate side by side.',
      icon: ArrowLeftRight,
    },
    {
      id: 'coachSkills',
      title: 'Coach & Skills',
      body: 'Chat with the coding agents already on your machine. Ask for guidance on your workflow, or have one author a SKILL.md for you conversationally — grounded in your real usage through the in-app ledger.',
      icon: Sparkles,
    },
    {
      id: 'settings',
      title: 'Settings',
      body: 'Themes, refresh cadence, providers, aliases, pricing, export and privacy. Check for updates lives here — manually, only when you ask.',
      icon: Settings,
    },
  ],
  design: [
    {
      id: 'welcome',
      title: 'Design next to the code.',
      body: 'Every project gets its own designs. Screens are real HTML, so what you approve is what an agent can build.',
      icon: Flame,
    },
    {
      id: 'canvas',
      title: 'One canvas per design',
      body: 'Lay screens out on pages, zoom from the whole flow down to a pixel, and go back to any earlier version.',
      icon: Frame,
    },
    {
      id: 'status',
      title: 'You approve',
      body: 'Screens move from draft to review to approved. When an approved screen changes, it says so.',
      icon: BadgeCheck,
    },
  ],
}

export const ONBOARDED_PREFERENCE = {
  workspace: 'workspaceOnboarded',
  analytics: 'analyticsOnboarded',
  design: 'designOnboarded',
} as const satisfies Record<AppVertical, keyof Preferences>

export function isOnboarded(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  if (!storage) return false
  try {
    return storage.getItem(ONBOARDING_KEY) === '1'
  } catch {
    return false
  }
}

export function markOnboarded(storage: Pick<Storage, 'setItem'> | null | undefined): void {
  if (!storage) return
  try {
    storage.setItem(ONBOARDING_KEY, '1')
  } catch {
    // storage can be unavailable; the walkthrough then returns on the next launch
  }
}
