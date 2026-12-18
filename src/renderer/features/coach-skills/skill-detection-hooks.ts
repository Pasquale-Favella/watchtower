import { useAtomValue } from '@effect/atom-react'
import { useMemo } from 'react'

import { preferencesAtom } from '@/renderer/platform/atoms/preferences-atoms.js'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { useOverviewScope } from '@/renderer/platform/hooks/use-scope-store.js'

import { coachSkillDetectionSlot } from './skill-detection-atoms.js'

export function useCoachSkillDetection(slot = coachSkillDetectionSlot) {
  const scope = useOverviewScope()
  const { skillsFrequency, skillsSpread } = useAtomValue(preferencesAtom)
  const request = useMemo(
    () => ({ scope, frequency: skillsFrequency, spread: skillsSpread }),
    [scope, skillsFrequency, skillsSpread],
  )
  return useRemote(
    slot,
    request,
    undefined,
    value => `${JSON.stringify(value.scope)}:${value.frequency}:${value.spread}`,
  )
}
