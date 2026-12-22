import { useAtomRefresh, useAtomSet } from '@effect/atom-react'
import {
  TERMINAL_WRITE_MAX_CHARS,
  type TerminalId,
  type TerminalOwner,
  terminalOwnerKey,
  terminalTargetPayload,
} from '@watchtower/shared/schemas/terminal'
import { useEffect, useMemo, useRef, useState } from 'react'

import { openExternalAtom } from '@/renderer/platform/lib/native-capabilities.js'

import {
  restartTerminalAtom,
  sendTerminalCommand,
  subscribeTerminalSession,
  terminalSessionAtom,
  terminalSessionAtomKey,
} from './terminal-atoms.js'
import { terminalInputChunks, type TerminalSessionEvent } from './terminal-storage.js'

export interface TerminalSessionController {
  /** Sends keystrokes or pasted text, split into server-sized writes. */
  readonly input: (data: string) => void
  readonly resize: (cols: number, rows: number) => void
  readonly restart: (cols: number, rows: number) => Promise<unknown>
  /** Opens or attaches the session again, for a pane whose session failed. */
  readonly reopen: () => void
  readonly openLink: (url: string) => void
}

/**
 * Attaches one pane to its Task-scoped session. Mounting opens or reattaches the session; unmounting
 * detaches it while the process keeps running. Input and resize are ordered per session.
 */
export function useTerminalSession(
  taskId: TerminalOwner,
  terminalId: TerminalId,
  onEvent: (event: TerminalSessionEvent) => void,
): TerminalSessionController {
  const ownerKey = terminalOwnerKey(taskId)
  const [identity, setIdentity] = useState({ key: ownerKey, owner: taskId })
  if (identity.key !== ownerKey) setIdentity({ key: ownerKey, owner: taskId })
  const owner = identity.key === ownerKey ? identity.owner : taskId
  const listenerRef = useRef(onEvent)
  // Setters from useAtomSet change identity on every render. They are read through refs so the
  // controller, and the pane's xterm built on it, stays stable for the life of the session.
  const restartTerminal = useAtomSet(restartTerminalAtom, { mode: 'promise' })
  const openExternal = useAtomSet(openExternalAtom)
  const restartRef = useRef(restartTerminal)
  const openExternalRef = useRef(openExternal)

  useEffect(() => {
    listenerRef.current = onEvent
    restartRef.current = restartTerminal
    openExternalRef.current = openExternal
  })

  // Listen before the session mounts so its first events reach the pane.
  useEffect(() => subscribeTerminalSession(owner, terminalId, event => listenerRef.current(event)), [owner, terminalId])
  const reopen = useAtomRefresh(terminalSessionAtom(terminalSessionAtomKey(owner, terminalId)))

  return useMemo<TerminalSessionController>(
    () => ({
      input: data => {
        for (const chunk of terminalInputChunks(data, TERMINAL_WRITE_MAX_CHARS)) {
          sendTerminalCommand(owner, terminalId, { _tag: 'write', data: chunk })
        }
      },
      resize: (cols, rows) => {
        sendTerminalCommand(owner, terminalId, { _tag: 'resize', cols, rows })
      },
      restart: (cols, rows) => restartRef.current({ ...terminalTargetPayload(owner), terminalId, cols, rows }),
      reopen,
      openLink: url => openExternalRef.current(url),
    }),
    [owner, reopen, terminalId],
  )
}
