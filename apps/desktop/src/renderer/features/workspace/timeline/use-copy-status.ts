import { type Dispatch, type SetStateAction, useEffect, useState } from 'react'

export type CopyStatus = 'idle' | 'copying' | 'copied' | 'failed'

const COPIED_FEEDBACK_MS = 1500

/** Copy button status. Once it settles on copied or failed it returns to idle after a short feedback window. */
export function useCopyStatus(): readonly [CopyStatus, Dispatch<SetStateAction<CopyStatus>>] {
  const [status, setStatus] = useState<CopyStatus>('idle')
  useEffect(() => {
    if (status === 'idle' || status === 'copying') return
    const id = window.setTimeout(() => {
      setStatus('idle')
    }, COPIED_FEEDBACK_MS)
    return () => {
      window.clearTimeout(id)
    }
  }, [status])
  return [status, setStatus]
}
