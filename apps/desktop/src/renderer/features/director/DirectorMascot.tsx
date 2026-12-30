import { WatchtowerMascot, type WatchtowerMascotProps } from '@/renderer/components/mascot/WatchtowerMascot'
import { cn } from '@/renderer/platform/lib/utils'

export function DirectorMascot({ className, ...props }: WatchtowerMascotProps) {
  return <WatchtowerMascot character="director" className={cn('text-primary', className)} {...props} />
}
