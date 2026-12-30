import type { HostDesignCapture } from '@watchtower/shared/rpc/host'

/** Both sides keep at least one pixel; a capture without any never ends. */
export const designCaptureScale = ({ width, height, longSide }: Omit<HostDesignCapture, 'url'>): number =>
  Math.min(1, Math.max(longSide / Math.max(width, height), 1 / Math.min(width, height)))
