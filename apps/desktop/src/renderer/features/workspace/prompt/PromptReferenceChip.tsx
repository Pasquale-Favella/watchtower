import { Box, GitPullRequest, MessagesSquare, Reply, Terminal } from 'lucide-react'
import type { ReactNode } from 'react'

import { TextTooltip } from '@/renderer/components/ui/tooltip'

import { WorkspaceFileIcon } from '../file-icons/WorkspaceFileIcon.js'

export type PromptReferenceKind = 'file' | 'skill' | 'command' | 'conversation' | 'pullRequest' | 'model' | 'reply'

const CHIP_CLASSES =
  'group/prompt-reference relative inline-flex max-w-full items-baseline gap-[0.2em] rounded-sm align-baseline font-medium leading-normal'

const KIND_CLASSES: Readonly<Record<PromptReferenceKind, string>> = {
  file: 'text-[oklch(0.62_0.11_215)]',
  skill: 'text-[oklch(0.62_0.16_322)]',
  command: 'text-[oklch(0.62_0.16_322)]',
  conversation: 'text-[oklch(0.6_0.13_270)]',
  pullRequest: 'text-[oklch(0.6_0.13_150)]',
  model: 'text-[oklch(0.64_0.13_60)]',
  reply: 'text-muted-foreground',
}

export function promptReferenceChipClass(kind: PromptReferenceKind): string {
  return `${CHIP_CLASSES} ${KIND_CLASSES[kind]}`
}

function defaultIcon(kind: PromptReferenceKind, label: string, path: string | undefined): ReactNode {
  switch (kind) {
    case 'file':
      return <WorkspaceFileIcon path={path ?? label} />
    case 'skill':
      return <Box />
    case 'command':
      return <Terminal />
    case 'conversation':
      return <MessagesSquare />
    case 'pullRequest':
      return <GitPullRequest />
    case 'model':
      return null
    case 'reply':
      return <Reply />
  }
}

function defaultTitle(kind: PromptReferenceKind, label: string, path: string | undefined): string | undefined {
  switch (kind) {
    case 'file':
      return path
    case 'skill':
      return `$${label}`
    case 'command':
      return `/${label}`
    case 'conversation':
      return `Chat: ${label}`
    case 'pullRequest':
      return `Pull request ${label}`
    case 'model':
      return label
    case 'reply':
      return `Replying to: ${label}`
  }
}

export function PromptReferenceChip({
  kind,
  label,
  path,
  icon,
  title,
}: {
  readonly kind: PromptReferenceKind
  readonly label: string
  readonly path?: string
  /** Replaces the kind's icon, such as the Harness mark of a model mention. */
  readonly icon?: ReactNode
  /** Replaces the kind's tooltip. */
  readonly title?: string
}): React.JSX.Element {
  return (
    <TextTooltip
      label={title ?? defaultTitle(kind, label, path)}
      trigger={
        <span className={promptReferenceChipClass(kind)}>
          <span aria-hidden="true" className="inline-flex shrink-0 self-center [&_svg]:size-[1em]">
            {icon ?? defaultIcon(kind, label, path)}
          </span>
          <span className="min-w-0 truncate whitespace-nowrap underline decoration-transparent underline-offset-[0.2em] transition-colors group-hover/prompt-reference:decoration-current">
            {label}
          </span>
        </span>
      }
    />
  )
}
