import { ChartNoAxesCombined, PanelsTopLeft } from 'lucide-react'

import type { AppVertical } from '@/renderer/platform/navigation'

export const VERTICALS = [
  { id: 'analytics', label: 'Analytics', icon: ChartNoAxesCombined },
  { id: 'workspace', label: 'Workspace', icon: PanelsTopLeft },
] as const satisfies readonly { id: AppVertical; label: string; icon: typeof ChartNoAxesCombined }[]
