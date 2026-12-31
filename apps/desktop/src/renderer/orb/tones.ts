import type { OrbLook, OrbTone } from '@/renderer/orb/chats-view'

export const ORB_TONE_TEXT: Record<OrbTone, string> = {
  amber: 'text-amber-600 dark:text-amber-400',
  indigo: 'text-indigo-600 dark:text-indigo-400',
  red: 'text-destructive',
  primary: 'text-primary',
  blue: 'text-blue-600 dark:text-blue-400',
  quiet: 'text-muted-foreground/35',
}

export const ORB_TONE_BADGE: Record<OrbLook['tone'], string> = {
  amber: 'bg-amber-700 text-white dark:bg-amber-400 dark:text-neutral-950',
  indigo: 'bg-indigo-600 text-white dark:bg-indigo-400 dark:text-neutral-950',
  red: 'bg-destructive text-white dark:text-neutral-950',
  primary: 'bg-primary text-white dark:text-neutral-950',
}
