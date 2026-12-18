import { type RefObject, useEffect, useEffectEvent, useState } from 'react'

/**
 * Content size of the viewport element, kept in sync by a ResizeObserver. The observer re-attaches
 * when the device id or state changes, because the element is replaced while the panel stays mounted.
 */
export function useDeviceViewportSize(
  ref: RefObject<HTMLElement | null>,
  deviceId: string | undefined,
  deviceState: string | undefined,
): { readonly width: number; readonly height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const observer = new ResizeObserver(entries => {
      const entry = entries[0]
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [ref, deviceId, deviceState])
  return size
}

/** Reports the tab title to the owner whenever it changes, reading the latest callback. */
export function useReportedDeviceTitle(onTitleChange: ((title: string) => void) | undefined, title: string): void {
  const report = useEffectEvent((next: string) => onTitleChange?.(next))
  useEffect(() => {
    report(title)
  }, [title])
}
