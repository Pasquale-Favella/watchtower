/** A phone, or a tablet without a mouse or keyboard cover. */
export const isTouchOnly = (): boolean => window.matchMedia('(hover: none) and (pointer: coarse)').matches
