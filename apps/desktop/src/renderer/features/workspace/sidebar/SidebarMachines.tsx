import type { ChatSummary, Machine } from '@watchtower/shared/schemas/machines'
import { ChevronDown, ChevronRight, Monitor, SquarePen } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { machineStatusLabel, useMachines, waitingChats } from '@/renderer/features/machines/public'
import { MachineStatusDot } from '@/renderer/features/machines/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { reportCommand } from '@/renderer/platform/lib/error-toast'

import { useSelectChatOnMachine } from '../navigation/use-workspace-navigation.js'
import { ProjectAvatar } from '../projects/ProjectAvatar.js'
import { compactElapsedTime } from './sidebar-time.js'

const TOAST_ID = 'workspace:machines'
/** The machine's own window lists the rest. */
const MAX_CHATS = 8

function chatStatus(chat: ChatSummary, nowMs: number): { readonly text: string; readonly className: string } {
  if (chat.needsYou) return { text: 'Needs you', className: 'text-amber-600 dark:text-amber-400 font-medium' }
  if (chat.status === 'running') return { text: 'Working', className: 'text-blue-600 dark:text-blue-400 font-medium' }
  return { text: compactElapsedTime(chat.lastActivityAt, nowMs), className: 'text-sidebar-muted-foreground' }
}

function MachineChat({
  chat,
  nowMs,
  onOpen,
}: {
  readonly chat: ChatSummary
  readonly nowMs: number
  readonly onOpen: () => void
}) {
  const status = chatStatus(chat, nowMs)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="text-sidebar-foreground/90 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground focus-visible:ring-ring flex h-7 w-full items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
      >
        <ProjectAvatar projectId={chat.project === 'No project' ? null : chat.projectId} name={chat.project} />
        <span className="min-w-0 flex-1 truncate text-[13px]">{chat.title}</span>
        <span className={`shrink-0 text-xs tabular-nums ${status.className}`}>{status.text}</span>
      </button>
    </li>
  )
}

function MachineGroup({
  machine,
  nowMs,
  onOpenChat,
  onNewChat,
}: {
  readonly machine: Machine
  readonly nowMs: number
  readonly onOpenChat: (chat: ChatSummary) => void
  readonly onNewChat: () => void
}) {
  const waiting = waitingChats(machine)
  const [expanded, setExpanded] = useState(true)
  const Chevron = expanded ? ChevronDown : ChevronRight
  const chats = machine.state._tag === 'Connected' ? machine.state.chats : []
  // What waits for the user comes first, and the server's order stays within each part.
  const shown = [...chats.filter(chat => chat.needsYou), ...chats.filter(chat => !chat.needsYou)].slice(0, MAX_CHATS)
  return (
    <section aria-label={machine.host} data-slot="sidebar-machine">
      <div className="flex h-7 items-center gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="focus-visible:ring-ring text-sidebar-foreground/90 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset"
        >
          <Chevron className="size-3 shrink-0" />
          <MachineStatusDot machine={machine} />
          <span className="min-w-0 truncate">{machine.host}</span>
          {waiting > 0 && (
            <span className="ml-auto shrink-0 rounded-full bg-amber-500/15 px-1.5 text-[10px] text-amber-700 tabular-nums dark:text-amber-400">
              {waiting} waiting
            </span>
          )}
        </button>
        {machine.state._tag === 'Connected' && (
          <TextTooltip
            label={`New chat on ${machine.host}`}
            trigger={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`New chat on ${machine.host}`}
                onClick={onNewChat}
              >
                <SquarePen />
              </Button>
            }
          />
        )}
      </div>
      {expanded &&
        (machine.state._tag === 'Connected' ? (
          shown.length > 0 ? (
            <ul className="space-y-0.5">
              {shown.map(chat => (
                <MachineChat key={chat.id} chat={chat} nowMs={nowMs} onOpen={() => onOpenChat(chat)} />
              ))}
            </ul>
          ) : (
            <p className="text-sidebar-muted-foreground px-6 pb-1 text-xs">No chats yet</p>
          )
        ) : (
          <p className="text-sidebar-muted-foreground px-6 pb-1 text-xs">{machineStatusLabel(machine)}</p>
        ))}
    </section>
  )
}

/** The machines this window does not work on. Hidden until one is added in Settings. */
export function SidebarMachines() {
  const { machines, current, moveTo } = useMachines()
  const selectChat = useSelectChatOnMachine()
  const nowMs = useTick(60_000)
  const others = machines?.filter(machine => machine.host !== current) ?? []
  if (others.length === 0 && current === null) return null

  const move = (host: string | null, beforeReload?: () => void) =>
    void reportCommand(TOAST_ID, `Couldn't switch to ${host ?? 'this computer'}`, moveTo(host, beforeReload))

  return (
    <section
      aria-label="Other machines"
      data-slot="sidebar-machines"
      className="border-sidebar-border max-h-[45%] shrink-0 space-y-1 overflow-y-auto border-t px-2 py-2"
    >
      {current !== null && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-full justify-start px-1 text-xs"
          onClick={() => move(null)}
        >
          <Monitor className="size-3.5" />
          Back to this computer
        </Button>
      )}
      {others.map(machine => (
        <MachineGroup
          key={machine.host}
          machine={machine}
          nowMs={nowMs}
          onOpenChat={chat =>
            move(machine.host, () =>
              selectChat({ machine: machine.host, chat: { projectId: chat.projectId, taskId: chat.id } }),
            )
          }
          onNewChat={() =>
            move(machine.host, () => selectChat({ machine: machine.host, chat: { projectId: null, taskId: null } }))
          }
        />
      ))}
    </section>
  )
}
