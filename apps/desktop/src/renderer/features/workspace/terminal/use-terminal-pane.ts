import { terminalRpcMessages } from '@watchtower/shared/rpc/terminal'
import type { TerminalId, TerminalOwner } from '@watchtower/shared/schemas/terminal'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from 'react'

import { isMac } from '@/renderer/features/workspace/platform-labels'

import {
  isTerminalCloseShortcut,
  isTerminalDrawerShortcut,
  terminalActionShortcut,
  terminalInputShortcut,
} from './terminal-keys.js'
import { bindTerminalOutput } from './terminal-output.js'
import { acceptTerminalFrame, type TerminalPaneStatus, type TerminalSessionEvent } from './terminal-storage.js'
import { isDarkDocument, readTerminalTheme } from './terminal-theme.js'
import { type TerminalSessionController, useTerminalSession } from './use-terminal-session.js'

export interface PaneView {
  readonly status: TerminalPaneStatus
  readonly exitCode: number | null
  readonly message: string | null
}

const INITIAL_VIEW: PaneView = { status: 'connecting', exitCode: null, message: null }

export interface TerminalPaneOptions {
  readonly owner: TerminalOwner
  readonly terminalId: TerminalId
  readonly onOpenLink: ((url: string) => void) | undefined
  readonly onStatusChange: (terminalId: TerminalId, status: TerminalPaneStatus) => void
  readonly visible: boolean
  readonly focused: boolean
}

export interface TerminalPaneBinding {
  readonly hostRef: RefObject<HTMLDivElement | null>
  readonly termRef: RefObject<Terminal | null>
  readonly view: PaneView
  readonly session: TerminalSessionController
  /** Shows the pane as failed after a restart request was rejected. */
  readonly reportRestartFailure: () => void
}

function pasteClipboard(term: Terminal): void {
  void navigator.clipboard
    .readText()
    .then(text => term.paste(text))
    .catch(() => undefined)
}

/**
 * Binds one xterm instance to a Task-scoped session. The pane view and the status reported to the
 * owner change together, in the same event that moves the session.
 */
export function useTerminalPane({
  owner,
  terminalId,
  onOpenLink,
  onStatusChange,
  visible,
  focused,
}: TerminalPaneOptions): TerminalPaneBinding {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const sinkRef = useRef<(event: TerminalSessionEvent) => void>(() => undefined)
  const runningRef = useRef(false)
  const lastSequenceRef = useRef<number | null>(null)
  const sentSizeRef = useRef<{ readonly cols: number; readonly rows: number } | null>(null)
  const [view, setView] = useState<PaneView>(INITIAL_VIEW)

  const session = useTerminalSession(owner, terminalId, event => sinkRef.current(event))

  const publish = (next: PaneView) => {
    setView(next)
    onStatusChange(terminalId, next.status)
  }
  const publishFromSession = useEffectEvent((next: PaneView) => publish(next))
  // A (re)bound session reports the status the pane shows now, as the owner may not have seen it for this terminal yet.
  const announceStatus = useEffectEvent(() => onStatusChange(terminalId, view.status))
  const openLink = useEffectEvent((uri: string) => {
    const open = onOpenLink ?? session.openLink
    open(uri)
  })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const root = document.documentElement
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.2,
      scrollback: 2_000,
      theme: readTerminalTheme(root, isDarkDocument(root)),
      // OSC 8 hyperlinks take the same external-open path as plain URLs, which accepts only http(s).
      linkHandler: {
        activate: (event, uri) => {
          event.preventDefault()
          openLink(uri)
        },
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault()
        openLink(uri)
      }),
    )
    term.open(host)
    termRef.current = term
    announceStatus()
    const output = bindTerminalOutput(term, data => {
      if (runningRef.current) session.input(data)
    })
    // The drawer owns Mod+J and its split/new shortcuts; xterm must not send them to the shell.
    term.attachCustomKeyEventHandler(event => {
      if (
        isTerminalDrawerShortcut(event, isMac) ||
        isTerminalCloseShortcut(event, isMac) ||
        terminalActionShortcut(event, isMac) !== null
      )
        return false
      if (event.type !== 'keydown') return true
      const data = terminalInputShortcut(event, isMac)
      if (data !== null) {
        event.preventDefault()
        event.stopPropagation()
        session.input(data)
        return false
      }
      const clipboardModifier = isMac
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && event.shiftKey && !event.metaKey
      if (clipboardModifier && !event.altKey && event.key.toLowerCase() === 'c' && term.hasSelection()) {
        event.preventDefault()
        void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined)
        return false
      }
      if (clipboardModifier && !event.altKey && event.key.toLowerCase() === 'v') {
        event.preventDefault()
        pasteClipboard(term)
        return false
      }
      return true
    })

    const syncSize = () => {
      if (host.clientWidth === 0 || host.clientHeight === 0) return
      fit.fit()
      if (!runningRef.current) return
      const last = sentSizeRef.current
      if (last && last.cols === term.cols && last.rows === term.rows) return
      sentSizeRef.current = { cols: term.cols, rows: term.rows }
      session.resize(term.cols, term.rows)
    }

    sinkRef.current = event => {
      if (event._tag === 'failed') {
        runningRef.current = false
        publishFromSession({ status: 'failed', exitCode: null, message: event.message })
        return
      }
      if (event._tag === 'ended') {
        runningRef.current = false
        publishFromSession({ status: 'ended', exitCode: null, message: null })
        return
      }
      if (!acceptTerminalFrame(lastSequenceRef.current, event)) return
      lastSequenceRef.current = event.sequence
      switch (event._tag) {
        case 'snapshot':
          output.restoreSnapshot(event.data)
          runningRef.current = event.status === 'running'
          sentSizeRef.current = { cols: event.cols, rows: event.rows }
          publishFromSession({ status: event.status, exitCode: event.exitCode, message: null })
          syncSize()
          return
        case 'output':
          output.append(event.data)
          return
        case 'exited':
          runningRef.current = false
          publishFromSession({ status: 'exited', exitCode: event.exitCode, message: null })
          return
        case 'restarted':
          term.reset()
          runningRef.current = true
          sentSizeRef.current = { cols: event.cols, rows: event.rows }
          publishFromSession({ status: 'running', exitCode: null, message: null })
          syncSize()
          return
      }
    }

    const resizeObserver = new ResizeObserver(() => syncSize())
    resizeObserver.observe(host)
    const themeObserver = new MutationObserver(() => {
      term.options.theme = readTerminalTheme(root, isDarkDocument(root))
    })
    themeObserver.observe(root, { attributes: true, attributeFilter: ['class'] })

    return () => {
      sinkRef.current = () => undefined
      resizeObserver.disconnect()
      themeObserver.disconnect()
      output.dispose()
      termRef.current = null
      term.dispose()
    }
  }, [session])

  // Focus follows the session reaching 'running' (an external event), not a handler, so it stays an effect.
  const active = visible && focused && view.status === 'running'
  const focusTerminal = useEffectEvent((shouldFocus: boolean) => {
    if (shouldFocus) termRef.current?.focus()
  })
  useEffect(() => {
    focusTerminal(active)
  }, [active])

  const reportRestartFailure = () => {
    publish({ status: 'failed', exitCode: null, message: terminalRpcMessages.failed })
  }

  return { hostRef, termRef, view, session, reportRestartFailure }
}
