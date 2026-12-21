import type { LedgerMcpStartupMode } from '@watchtower/shared/schemas/ledger-mcp'
import { Check, Copy, KeyRound, RotateCcw, Server } from 'lucide-react'
import { type JSX, useState } from 'react'
import { toast } from 'sonner'

import { DamagedLedgerPanel } from '@/renderer/components/blocks/DamagedLedgerPanel'
import { Button } from '@/renderer/components/ui/button'
import { Card } from '@/renderer/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { PaneHeader } from '@/renderer/features/settings/pane-parts'
import { useMcpCopyNotice } from '@/renderer/features/settings/use-mcp-copy-notice'
import { useSettingsMcpStore } from '@/renderer/features/settings/use-settings-store'
import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast'
import { remoteData, remoteErrorMessage, remoteLedgerUnavailable } from '@/renderer/platform/lib/remote'

/** One toast slot for the pane's commands, so a repeated failure updates it in place. */
const MCP_TOAST_ID = 'settings:mcp'

const STARTUP_OPTIONS: Array<{ value: LedgerMcpStartupMode; label: string }> = [
  { value: 'on-demand', label: 'On demand' },
  { value: 'at-launch', label: 'At Watchtower launch' },
]

/** Settings › Local MCP: the app-level loopback HTTP server used by Copilot
 * and explicitly configured local MCP clients. The token is never persisted;
 * copying the config is the explicit action that reveals it to the user. */
export function McpPane(): JSX.Element {
  const {
    status: statusQuery,
    setStartupMode: setStartupModeCommand,
    getConnection,
    clearConnection,
    regenerateToken: regenerateTokenCommand,
  } = useSettingsMcpStore()
  const status = remoteData(statusQuery)
  const statusError = remoteErrorMessage(statusQuery)
  const [busy, setBusy] = useState(false)
  const { copied, flash: flashCopied, clear: clearCopied } = useMcpCopyNotice(clearConnection)

  const setStartupMode = async (value: string): Promise<void> => {
    const mode = value as LedgerMcpStartupMode
    setBusy(true)
    dismissErrorToast(MCP_TOAST_ID)
    try {
      const result = await setStartupModeCommand(mode)
      if (!result.ok) showErrorToast(MCP_TOAST_ID, "Couldn't change when the MCP server starts", result.message)
    } finally {
      setBusy(false)
    }
  }

  const copyConfig = async (): Promise<void> => {
    setBusy(true)
    clearCopied()
    dismissErrorToast(MCP_TOAST_ID)
    try {
      const result = await getConnection(undefined)
      if (result.ok) {
        try {
          await navigator.clipboard.writeText(result.connection.config)
          flashCopied()
        } catch (err) {
          showErrorToast(MCP_TOAST_ID, "Couldn't copy the MCP config", err instanceof Error ? err.message : String(err))
        }
      } else {
        showErrorToast(MCP_TOAST_ID, "Couldn't copy the MCP config", result.message)
      }
    } finally {
      clearConnection()
      setBusy(false)
    }
  }

  const regenerateToken = async (): Promise<void> => {
    setBusy(true)
    clearCopied()
    dismissErrorToast(MCP_TOAST_ID)
    try {
      const result = await regenerateTokenCommand(undefined)
      if (result.ok)
        toast.success('Token regenerated', {
          id: MCP_TOAST_ID,
          description: 'Existing MCP clients were disconnected. Copy the config again to reconnect them.',
        })
      else showErrorToast(MCP_TOAST_ID, "Couldn't regenerate the token", result.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex max-w-md flex-col gap-3">
      <PaneHeader title="Local MCP" subtitle="Let MCP-compatible apps on this computer read your Watchtower ledger." />

      {remoteLedgerUnavailable(statusQuery) ? (
        <DamagedLedgerPanel />
      ) : (
        <Card className="flex flex-col gap-4 px-4 py-4">
          <div className="flex items-start gap-2.5">
            <Server className="text-brand-text mt-0.5 size-4 shrink-0" />
            <div className="min-w-0">
              <p className="text-foreground text-[12.5px] font-medium">Ledger MCP server</p>
              <p className="text-muted-foreground mt-0.5 text-[11px] leading-snug">
                The server stays on 127.0.0.1 and is available only while Watchtower is running.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="settings-mcp-startup" className="text-foreground text-[12.5px] font-medium">
              Startup
            </label>
            <p className="text-muted-foreground text-[11px]">
              On demand starts it when Coach or another local app asks for the connection. Launch prewarms it with
              Watchtower.
            </p>
            <Select
              value={status?.startupMode ?? 'on-demand'}
              onValueChange={value => {
                if (value) void setStartupMode(value)
              }}
              disabled={busy}
            >
              <SelectTrigger id="settings-mcp-startup" size="sm" className="mt-1 w-full text-[12.5px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STARTUP_OPTIONS.map(option => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="border-border flex items-center justify-between gap-3 rounded-md border px-3 py-2">
            <div className="min-w-0">
              <p className="text-foreground text-[11.5px] font-medium">Status</p>
              <p className="text-muted-foreground truncate text-[10.5px]">
                {status?.running ? `Running at ${status.url}` : 'Not running'}
              </p>
            </div>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${status?.running ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}
            >
              {status?.running ? 'Running' : 'Stopped'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void copyConfig()}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? 'Copied' : 'Copy MCP config'}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void regenerateToken()}>
              <RotateCcw className="size-3.5" />
              Regenerate token
            </Button>
          </div>
          <p className="text-muted-foreground flex items-start gap-1.5 text-[10.5px] leading-snug">
            <KeyRound className="mt-0.5 size-3 shrink-0" />
            The copied config contains a local bearer token. Treat it like a password; regenerating it disconnects
            existing clients.
          </p>
          {statusError && <p className="text-destructive text-[11px]">{statusError}</p>}
        </Card>
      )}
    </div>
  )
}
