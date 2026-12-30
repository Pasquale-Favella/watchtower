import type { OrbChat } from '@watchtower/shared/schemas/orb-chats'
import { ChevronLeft, ChevronRight } from 'lucide-react'

import { WatchtowerMascot } from '@/renderer/components/mascot/WatchtowerMascot'
import { itemKey, itemLabel } from '@/renderer/orb/chats-view'
import { useKeptFocus, useOrbNow } from '@/renderer/orb/now-store'
import { OrbItemCard } from '@/renderer/orb/OrbItemCard'
import { ChatProject, IconAction } from '@/renderer/orb/panel-parts'
import { LABEL } from '@/renderer/orb/panel-styles'
import { ORB_TONE_TEXT } from '@/renderer/orb/tones'
import { compactElapsedTime } from '@/renderer/platform/lib/elapsed-time'
import { cn } from '@/renderer/platform/lib/utils'

const ROWS = 5
const ROWS_UNDER_ITEM = 2

export function OrbNow() {
  const { item, armed, index, total, show, working, workingCount, now, orbControls } = useOrbNow()
  const focusRef = useKeptFocus()
  const room = item ? ROWS_UNDER_ITEM : ROWS
  const rows = working.slice(0, workingCount > room ? room - 1 : room)
  const hidden = workingCount - rows.length
  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      className="-mx-4 -my-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 outline-none"
    >
      <p role="status" className="sr-only">
        {item ? `${itemLabel(item)}: ${item.title}` : 'Nothing needs you'}
      </p>
      {item ? (
        <section aria-label="Needs you">
          <div className="mb-1.5 flex h-6 items-center">
            <p className={cn(LABEL, 'flex-1')}>Needs you</p>
            {total > 1 && (
              <span className="text-muted-foreground flex items-center text-[11px] tabular-nums">
                <IconAction label="Previous" disabled={index === 0} onClick={() => show(index - 1)}>
                  <ChevronLeft />
                </IconAction>
                {index + 1} of {total}
                <IconAction label="Next" disabled={index === total - 1} onClick={() => show(index + 1)}>
                  <ChevronRight />
                </IconAction>
              </span>
            )}
          </div>
          <OrbItemCard key={itemKey(item)} item={item} armed={armed} now={now} onOpenChat={orbControls.openChat} />
        </section>
      ) : (
        <div className="flex flex-col items-center gap-2 py-5 text-center">
          <WatchtowerMascot
            mood={workingCount > 0 ? 'idle' : 'done'}
            motion="still"
            size={44}
            className="text-primary"
          />
          <p className="text-sm font-medium">Nothing needs you</p>
          <p className="text-muted-foreground text-xs">
            {workingCount === 0
              ? 'No chat is working right now.'
              : `${workingCount} ${workingCount === 1 ? 'chat is' : 'chats are'} working.`}
          </p>
        </div>
      )}
      {workingCount > 0 && (
        <section aria-label="Working" className={cn(item && 'border-t pt-3')}>
          <p className={cn(LABEL, 'mb-1')}>Working {workingCount}</p>
          {rows.map(chat => (
            <WorkingRow key={chat.taskId} chat={chat} now={now} onOpen={() => orbControls.openChat(chat)} />
          ))}
          {hidden > 0 && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground h-6 px-1.5 text-xs"
              onClick={() => orbControls.openApp('workspace')}
            >
              {hidden} more in Watchtower
            </button>
          )}
        </section>
      )}
    </div>
  )
}

function WorkingRow({
  chat,
  now,
  onOpen,
}: {
  readonly chat: OrbChat
  readonly now: number
  readonly onOpen: () => void
}) {
  return (
    <button
      type="button"
      className="hover:bg-muted flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left"
      onClick={onOpen}
    >
      <ChatProject chat={chat} />
      <span className="min-w-0 flex-1 truncate text-[13px]">{chat.title}</span>
      <span className={cn('flex shrink-0 items-center gap-1 text-xs tabular-nums', ORB_TONE_TEXT.blue)}>
        {compactElapsedTime(chat.since, now)}
        <WatchtowerMascot mood="working" motion="still" size={16} />
      </span>
    </button>
  )
}
