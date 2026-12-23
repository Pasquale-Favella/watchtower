import { useScanning } from '@/renderer/platform/hooks/use-scan-store'

export function ScanIndicator() {
  const scanning = useScanning()
  return (
    <div
      className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px] transition-colors ${scanning ? 'bg-primary animate-pulse' : 'bg-transparent'}`}
      role="status"
      aria-label={scanning ? 'Refreshing data in the background' : undefined}
    />
  )
}
