import { GenIcon, type IconBaseProps, type IconTree } from 'react-icons'

import WatchtowerLogo from '@/renderer/assets/images/watchtower-logo.json'

/** Hugs the mark with a small optical pad (paths span x 210-1128, y 69-1021). */
const CROPPED_VIEWBOX = '190 44 960 1008'

const iconTree: IconTree = {
  ...WatchtowerLogo,
  attr: { ...WatchtowerLogo.attr, viewBox: CROPPED_VIEWBOX },
}

export const WatchtowerIcon = (props: IconBaseProps) => GenIcon(iconTree)(props)
