import { Fragment } from 'react'
import { IconBase, type IconBaseProps } from 'react-icons'

import { useMotionEnabled } from '@/renderer/platform/lib/motion'

import { mascotArt, mascotViewBox } from './mascot-art.js'
import { useMascotMotion } from './use-mascot-motion.js'

export function WatchtowerGreeting(props: IconBaseProps): React.JSX.Element {
  const animated = useMotionEnabled()
  const root = useMascotMotion<HTMLSpanElement>('greeting', animated)
  return (
    <span ref={root} className="inline-flex shrink-0">
      <IconBase viewBox={mascotViewBox} overflow="visible" {...props}>
        <Fragment key={animated ? 'animated' : 'still'}>{mascotArt}</Fragment>
      </IconBase>
    </span>
  )
}
