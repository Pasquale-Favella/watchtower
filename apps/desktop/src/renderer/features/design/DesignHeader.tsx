import type { ReactNode } from 'react'

import { SidebarTrigger } from '@/renderer/components/ui/sidebar'

export function DesignHeader({ children }: { readonly children?: ReactNode }) {
  return (
    <header aria-label="Design header" className="titlebar-row flex shrink-0 items-center gap-2 border-b text-sm">
      <SidebarTrigger aria-label="Toggle design navigation" />
      {children}
    </header>
  )
}
