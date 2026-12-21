import { Download, ExternalLink, RefreshCcw, Sparkles } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Switch } from '@/renderer/components/ui/switch'
import { useAutomaticUpdateChecksStore } from '@/renderer/features/settings/use-settings-store'
import { releasePageUrl, REPO_URL } from '@/renderer/features/updates/public'
import { useSettingsUpdatesStore } from '@/renderer/features/updates/public'
import { formatAppLastChecked, releaseNotesView } from '@/renderer/features/updates/public'
import { ReleaseNotesDialog } from '@/renderer/features/updates/public'
import { useNativeStore } from '@/renderer/platform/hooks/use-native-store'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast'

const AUTOMATIC_CHECKS_TOAST_ID = 'settings:automatic-update-checks'

const AUTOMATIC_CHECKS_HELP =
  'Checks at launch and every 4 hours. Downloads and installs always need your click; coding agent CLIs are checked with your own package managers.'

/** Settings > About: the "Automatically check for updates" switch (ADR 0048). */
function AutomaticChecksSwitch(): React.JSX.Element {
  const { enabled, loadError, setEnabled } = useAutomaticUpdateChecksStore()
  const [pending, setPending] = useState(false)

  const change = async (next: boolean) => {
    setPending(true)
    dismissErrorToast(AUTOMATIC_CHECKS_TOAST_ID)
    try {
      const result = await setEnabled(next)
      if (!result.ok)
        showErrorToast(AUTOMATIC_CHECKS_TOAST_ID, "Couldn't change automatic update checks", result.message)
    } catch {
      showErrorToast(
        AUTOMATIC_CHECKS_TOAST_ID,
        "Couldn't change automatic update checks",
        'The change could not be saved.',
      )
    }
    setPending(false)
  }

  return (
    <div className="mt-3 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <label htmlFor="automatic-update-checks" className="text-foreground text-[12.5px] font-medium">
          Automatically check for updates
        </label>
        <p id="automatic-update-checks-help" className="text-muted-foreground mt-0.5 text-[11px] leading-snug">
          {AUTOMATIC_CHECKS_HELP}
        </p>
        {loadError && (
          <p role="alert" className="text-destructive mt-1 text-[11px]">
            {loadError}
          </p>
        )}
      </div>
      <Switch
        id="automatic-update-checks"
        aria-label="Automatically check for updates"
        aria-describedby="automatic-update-checks-help"
        checked={enabled ?? true}
        disabled={enabled === null || pending}
        onCheckedChange={next => void change(next)}
      />
    </div>
  )
}

export function AboutSection(): React.JSX.Element {
  const { openExternal: open } = useNativeStore()
  const {
    status,
    activity,
    error,
    loadFailed,
    canCheck,
    canDownload,
    canInstall,
    showDownload,
    showInstall,
    check,
    download,
    install,
    load,
  } = useSettingsUpdatesStore()
  const releaseUrl = status?.tag ? releasePageUrl(status.tag) : `${REPO_URL}/releases/latest`
  const notes = releaseNotesView(status)
  const [notesOpen, setNotesOpen] = useState(false)
  const now = useTick(60_000)
  const lastChecked = formatAppLastChecked(status?.checkedAt ?? null, now)

  return (
    <div>
      <p className="text-muted-foreground text-[10.5px] font-semibold tracking-[0.05em] uppercase">About</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <span className="text-foreground text-[12.5px]">
          {status ? `Version ${status.currentVersion}` : 'Version unavailable'}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canCheck}
          onClick={() => check(undefined)}
          className="text-[11px]"
        >
          <RefreshCcw className={activity === 'check' ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {activity === 'check' ? 'Checking…' : 'Check for updates'}
        </Button>
        {showDownload && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canDownload}
            onClick={() => download(undefined)}
            className="text-[11px]"
          >
            <Download className="size-3.5" />
            Download update
          </Button>
        )}
        {notes !== null && (
          <Button type="button" variant="outline" size="sm" onClick={() => setNotesOpen(true)} className="text-[11px]">
            <Sparkles className="size-3.5" />
            What's new
          </Button>
        )}
        {showInstall && (
          <Button
            type="button"
            size="sm"
            disabled={!canInstall}
            onClick={() => install(undefined)}
            className="text-[11px]"
          >
            Restart to install
          </Button>
        )}
      </div>
      {loadFailed && (
        <Button type="button" variant="outline" size="sm" onClick={() => load(undefined)} className="mt-2 text-[11px]">
          Retry update status
        </Button>
      )}
      <div aria-live="polite" className="text-muted-foreground mt-1.5 text-[11px] leading-snug">
        {status?.phase === 'current' && <p>You're on the latest compatible stable version.</p>}
        {status?.phase === 'available' && <p>Update available: {status.latestVersion}</p>}
        {status?.phase === 'downloading' && (
          <div>
            <p>Downloading update: {Math.floor(status.progress ?? 0)}%</p>
            <progress className="mt-1 w-48" aria-label="Update download" value={status.progress ?? 0} max={100} />
          </div>
        )}
        {status?.phase === 'ready' && <p>Version {status.latestVersion} is ready. Restart to install it.</p>}
        {status?.phase === 'installing' && <p>Closing Watchtower to install the update…</p>}
        {status?.message && <p>{status.message}</p>}
        {lastChecked && <p>{lastChecked}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      <AutomaticChecksSwitch />
      {notes !== null && <ReleaseNotesDialog notes={notes} open={notesOpen} onOpenChange={setNotesOpen} />}
      <p className="text-muted-foreground mt-1.5 text-[11px] leading-snug">
        <button
          type="button"
          className="decoration-brand-text/40 text-brand-text inline underline underline-offset-2"
          onClick={() => open(releaseUrl)}
        >
          Open release page <ExternalLink className="inline size-3" />
        </button>
      </p>
      <p className="text-muted-foreground mt-1.5 text-[11px] leading-snug">
        Watchtower is open source ·{' '}
        <button
          type="button"
          className="decoration-brand-text/40 text-brand-text inline underline underline-offset-2"
          onClick={() => open(REPO_URL)}
        >
          GitHub repository <ExternalLink className="inline size-3" />
        </button>
      </p>
    </div>
  )
}
