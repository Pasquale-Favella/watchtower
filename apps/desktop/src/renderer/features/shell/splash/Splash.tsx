import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import { useRef } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Beacon } from '@/renderer/features/shell/splash/Beacon'
import { Ellipsis } from '@/renderer/features/shell/splash/Ellipsis'
import { statusMessage, stepIndex } from '@/renderer/features/shell/splash/progress'
import { Tally } from '@/renderer/features/shell/splash/Tally'
import { useScanStore } from '@/renderer/platform/hooks/use-scan-store'
import { motionClass, motionEnabled } from '@/renderer/platform/lib/motion'
import { cn } from '@/renderer/platform/lib/utils'

/** Shown until the store has a report. A failed initial scan offers a retry instead of leaving the user stuck. */
export function Splash() {
  const { progress: providers, stage, scanError: error, refreshScan: refresh } = useScanStore()

  const root = useRef<HTMLDivElement>(null)

  const step = stepIndex(stage, providers)
  const message = statusMessage(step, providers)
  const totalFiles = providers.reduce((n, p) => n + (p.processed ?? 0), 0)

  useGSAP(
    () => {
      if (!motionEnabled()) return
      const q = gsap.utils.selector(root)

      gsap
        .timeline({ defaults: { ease: 'power3.out' } })
        .from(q('[data-splash=beacon]'), { scale: 0.6, opacity: 0, duration: 0.7, ease: 'back.out(1.6)' })
        .from(q('[data-splash=fade]'), { y: 6, opacity: 0, duration: 0.4, stagger: 0.08 }, '-=0.25')
    },
    { scope: root },
  )

  useGSAP(
    () => {
      if (!motionEnabled()) return
      gsap.from('[data-splash=status]', { y: 8, opacity: 0, filter: 'blur(3px)', duration: 0.35, ease: 'power2.out' })
    },
    { scope: root, dependencies: [message] },
  )

  return (
    <div
      ref={root}
      role="status"
      aria-live="polite"
      aria-busy={!error}
      className="bg-background text-foreground fixed inset-0 z-100 flex flex-col items-center justify-center overflow-hidden"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 [background:radial-gradient(circle_at_50%_34%,color-mix(in_oklab,var(--primary)_9%,transparent),transparent_60%)]"
      />

      <div aria-hidden className="titlebar-row absolute inset-x-0 top-0" />

      <div className="relative flex w-80 flex-col items-center">
        <Beacon providers={providers} error={Boolean(error)} />

        <h1 className="mt-6 text-lg font-bold tracking-tight">Watchtower</h1>

        <div data-splash="fade" className="mt-1 h-5 overflow-hidden text-center">
          {!error && (
            <span key={message} data-splash="status" className="text-muted-foreground inline-block text-[12.5px]">
              {message}
              <Ellipsis />
            </span>
          )}
        </div>

        {!error && <Tally sources={providers.length} files={totalFiles} />}

        {error && (
          <div
            className={cn(
              'border-border bg-card mt-5 flex w-full flex-col items-center gap-2 rounded-md border px-3 py-2.5 text-center',
              motionClass('', 'animate-in fade-in slide-in-from-bottom-1'),
            )}
          >
            <span className="text-destructive text-[11.5px]">{error}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => refresh(undefined)}>
              Retry
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
