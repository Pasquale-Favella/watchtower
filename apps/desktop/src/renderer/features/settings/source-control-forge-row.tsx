import type { ForgeDiscovery } from '@watchtower/shared/rpc/source-control'
import { type ForgeDefinition, normalizeForgeHost } from '@watchtower/shared/schemas/forges'
import type {
  ForgeHostView,
  ForgeSettingsView,
  SourceControlSettingsMutation,
} from '@watchtower/shared/schemas/source-control-settings'
import { ChevronDown, ExternalLink, Plus, Trash2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Switch } from '@/renderer/components/ui/switch'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast'
import { cn } from '@/renderer/platform/lib/utils'

import type { SourceControlSettingsCommandResult } from './source-control-hooks'
import { forgeStatus, isAccountRevealed, type SourceControlTone } from './source-control-state'

const TONE_CLASSES: Record<SourceControlTone, string> = {
  available: 'bg-emerald-500',
  unavailable: 'bg-amber-500',
  checking: 'bg-muted-foreground/40',
}
const FIELD_LABEL = 'text-muted-foreground text-[10.5px] font-semibold tracking-[0.05em] uppercase'

export interface ForgeRowProps {
  readonly definition: ForgeDefinition
  readonly discovery: ForgeDiscovery | null
  readonly settings: ForgeSettingsView | null
  readonly encryptionAvailable: boolean
  readonly onUpdate: (mutation: SourceControlSettingsMutation) => Promise<SourceControlSettingsCommandResult>
  readonly onOpenUrl: (url: string) => void
  /** Extra controls on the row, such as GitHub's offer-when-adding switch. */
  readonly action?: ReactNode
}

/** One forge in Settings › Source control: how it is reached, and the hosts and credentials it uses. */
export function ForgeRow(props: ForgeRowProps): React.JSX.Element {
  const { definition, discovery, settings } = props
  const [expanded, setExpanded] = useState(false)
  const status = forgeStatus(definition, discovery, settings)
  const update = (mutation: SourceControlSettingsMutation) =>
    props.onUpdate(mutation).then(result => {
      const toastId = `settings:source-control:${definition.kind}`
      if (result.ok) dismissErrorToast(toastId)
      else showErrorToast(toastId, `Couldn't save ${definition.label} settings`, result.message)
      return result.ok
    })
  const detailsId = `source-control-forge-${definition.kind}`
  return (
    <div>
      <div className="flex items-start justify-between gap-4 px-3 py-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            role="img"
            aria-label={status.tone}
            className={cn('mt-1.5 inline-block size-2 shrink-0 rounded-full', TONE_CLASSES[status.tone])}
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-foreground flex flex-wrap items-center gap-1.5 text-[12.5px] font-medium">
              {definition.label}
              {discovery?.version && (
                <code className="bg-muted rounded px-1 py-0.5 text-[10.5px]">
                  {definition.cli?.executable} {discovery.version}
                </code>
              )}
              {status.badge && <Badge variant="outline">{status.badge}</Badge>}
            </p>
            <p className="text-muted-foreground text-[11px]">{status.summary}</p>
            {discovery?.cli === 'ready' && discovery.account && (
              <p className="text-muted-foreground text-[11px]">
                <AccountReveal account={discovery.account} />
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {props.action}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${definition.label} settings`}
            onClick={() => setExpanded(open => !open)}
          >
            <ChevronDown className={cn('transition-transform', expanded && 'rotate-180')} />
          </Button>
        </div>
      </div>
      {expanded && (
        <div id={detailsId} className="flex flex-col gap-3 px-3 pb-3 pl-7">
          <ForgeHelp definition={definition} onOpenUrl={props.onOpenUrl} />
          {settings && (
            <>
              <div className="flex flex-col gap-1.5">
                <p className={FIELD_LABEL}>Hosts</p>
                {settings.hosts.map(host => (
                  <HostEditor
                    key={host.host}
                    definition={definition}
                    host={host}
                    encryptionAvailable={props.encryptionAvailable}
                    onUpdate={update}
                  />
                ))}
                {definition.selfHosted && <AddHost definition={definition} onUpdate={update} />}
              </div>
              {definition.usesEmail && <EmailEditor settings={settings} onUpdate={update} />}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The account stays out of view until asked for: it is personal and rarely needed. */
function AccountReveal({ account }: { readonly account: string }) {
  const [revealedAccount, setRevealedAccount] = useState<string | null>(null)
  return (
    <span>
      Account:{' '}
      {isAccountRevealed(revealedAccount, account) ? (
        <span className="text-foreground font-medium">{account}</span>
      ) : (
        <button
          type="button"
          onClick={() => setRevealedAccount(account)}
          className="text-foreground focus-visible:ring-ring/50 rounded underline underline-offset-2 outline-none focus-visible:ring-3"
        >
          Click to reveal account
        </button>
      )}
    </span>
  )
}

function ForgeHelp(props: { readonly definition: ForgeDefinition; readonly onOpenUrl: (url: string) => void }) {
  const { definition } = props
  const tokenUrl = definition.publicHost ? definition.newTokenUrl(definition.publicHost) : null
  return (
    <div className="text-muted-foreground flex flex-col gap-1 text-[11px]">
      {definition.cli && (
        <span>
          Uses your {definition.cli.label} login. Sign in with{' '}
          <code className="bg-muted rounded px-1 py-0.5">{definition.cli.loginCommand}</code> on this computer, or save
          a token for a host below.
        </span>
      )}
      <span>
        {definition.tokenLabel}: {definition.tokenHelp}
      </span>
      {tokenUrl && (
        <Button type="button" variant="link" size="xs" className="w-fit px-0" onClick={() => props.onOpenUrl(tokenUrl)}>
          <ExternalLink /> Create a token
        </Button>
      )}
    </div>
  )
}

function HostEditor(props: {
  readonly definition: ForgeDefinition
  readonly host: ForgeHostView
  readonly encryptionAvailable: boolean
  readonly onUpdate: (mutation: SourceControlSettingsMutation) => Promise<boolean>
}) {
  const { definition, host } = props
  const [token, setToken] = useState('')
  const [account, setAccount] = useState(host.account ?? '')
  const [pending, setPending] = useState(false)
  const run = (mutation: SourceControlSettingsMutation) => {
    setPending(true)
    return props.onUpdate(mutation).finally(() => setPending(false))
  }
  const accountChanged = account.trim() !== (host.account ?? '')
  return (
    <div className="border-border flex flex-col gap-2 rounded-md border p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <code className="truncate text-[12px]">{host.host}</code>
          {host.builtIn && <Badge variant="secondary">Built in</Badge>}
          {host.hasToken && <Badge variant="outline">Token saved</Badge>}
        </span>
        <span className="flex items-center gap-1.5">
          <TextTooltip
            label={host.enabled ? 'Turn this host off' : 'Turn this host on'}
            trigger={
              <Switch
                aria-label={`Use ${host.host}`}
                checked={host.enabled}
                disabled={pending}
                onCheckedChange={enabled =>
                  void run({
                    _tag: 'set-host',
                    forge: definition.kind,
                    host: host.host,
                    enabled,
                    account: host.account,
                  })
                }
              />
            }
          />
          {!host.builtIn && (
            <TextTooltip
              label="Remove this host and its token"
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${host.host}`}
                  disabled={pending}
                  onClick={() => void run({ _tag: 'remove-host', forge: definition.kind, host: host.host })}
                >
                  <Trash2 />
                </Button>
              }
            />
          )}
        </span>
      </div>
      {definition.kind === 'github' && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={event => {
            event.preventDefault()
            void run({
              _tag: 'set-host',
              forge: definition.kind,
              host: host.host,
              enabled: host.enabled,
              account: account.trim() || null,
            })
          }}
        >
          <Input
            aria-label={`gh account for ${host.host}`}
            placeholder="gh account (active account when empty)"
            value={account}
            maxLength={256}
            disabled={pending}
            onChange={event => setAccount(event.target.value)}
            className="h-7 text-[12px]"
          />
          <Button type="submit" size="xs" variant="outline" disabled={pending || !accountChanged}>
            Save account
          </Button>
        </form>
      )}
      <form
        className="flex items-center gap-1.5"
        onSubmit={event => {
          event.preventDefault()
          void run({ _tag: 'set-token', forge: definition.kind, host: host.host, token: token.trim() }).then(saved => {
            if (saved) setToken('')
          })
        }}
      >
        <Input
          type="password"
          autoComplete="off"
          aria-label={`${definition.tokenLabel} for ${host.host}`}
          placeholder={
            props.encryptionAvailable
              ? host.hasToken
                ? 'Enter a new token to replace the saved one'
                : definition.tokenLabel
              : 'Secure storage is unavailable on this system'
          }
          value={token}
          maxLength={4096}
          disabled={pending || !props.encryptionAvailable}
          onChange={event => setToken(event.target.value)}
          className="h-7 text-[12px]"
        />
        <Button type="submit" size="xs" variant="outline" disabled={pending || !token.trim()}>
          Save token
        </Button>
        {host.hasToken && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={pending}
            onClick={() => void run({ _tag: 'set-token', forge: definition.kind, host: host.host, token: null })}
          >
            Remove token
          </Button>
        )}
      </form>
    </div>
  )
}

function AddHost(props: {
  readonly definition: ForgeDefinition
  readonly onUpdate: (mutation: SourceControlSettingsMutation) => Promise<boolean>
}) {
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={event => {
        event.preventDefault()
        const host = normalizeForgeHost(value)
        setInvalid(host === null)
        if (host === null) return
        void props
          .onUpdate({ _tag: 'set-host', forge: props.definition.kind, host, enabled: true, account: null })
          .then(saved => {
            if (saved) setValue('')
          })
      }}
    >
      <Input
        aria-label={`Add a self-hosted ${props.definition.label} host`}
        aria-invalid={invalid}
        placeholder={`Self-hosted ${props.definition.label} host, e.g. git.example.com`}
        value={value}
        maxLength={253}
        onChange={event => setValue(event.target.value)}
        className="h-7 text-[12px]"
      />
      <Button type="submit" size="xs" variant="outline" disabled={!value.trim()}>
        <Plus /> Add host
      </Button>
    </form>
  )
}

function EmailEditor(props: {
  readonly settings: ForgeSettingsView
  readonly onUpdate: (mutation: SourceControlSettingsMutation) => Promise<boolean>
}) {
  const [email, setEmail] = useState(props.settings.email ?? '')
  const changed = email.trim() !== (props.settings.email ?? '')
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={event => {
        event.preventDefault()
        void props.onUpdate({ _tag: 'set-email', forge: props.settings.kind, email: email.trim() || null })
      }}
    >
      <p className={FIELD_LABEL}>Atlassian account email</p>
      <span className="text-muted-foreground text-[11px]">
        Set it to use an API token; leave it empty for a repository, project or workspace access token.
      </span>
      <span className="flex items-center gap-1.5">
        <Input
          type="email"
          aria-label="Atlassian account email"
          placeholder="you@example.com"
          value={email}
          maxLength={320}
          onChange={event => setEmail(event.target.value)}
          className="h-7 text-[12px]"
        />
        <Button type="submit" size="xs" variant="outline" disabled={!changed}>
          Save email
        </Button>
      </span>
    </form>
  )
}
