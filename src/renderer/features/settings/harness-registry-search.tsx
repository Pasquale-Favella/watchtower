import { ExternalLink, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { ScrollArea } from '@/renderer/components/ui/scroll-area'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { HarnessIcon } from '@/renderer/features/coach-skills/harness-icon'
import { useNativeStore } from '@/renderer/shared/hooks/use-native-store'
import { ACP_REGISTRY_LIMITS, type AcpRegistryAgent } from '@/shared/schemas/acp-registry.js'

import {
  ACP_DRIVER,
  isConfiguredRegistryAgent,
  REGISTRY_SEARCH_DEBOUNCE_MS,
  REGISTRY_SEARCH_INPUT_ID,
  registryProgressLabel,
  registrySearchRequest,
  selectableRegistryAgents,
} from './harness-add-dialog-logic'
import { useAcpRegistryStore, useHarnessInstancesStore } from './use-settings-store'

/** The query as the search sees it: it follows the typed text once typing has paused. */
function useSettledText(text: string): string {
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text), REGISTRY_SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [text])
  return settled
}

/**
 * Add provider's ACP Registry search: type to filter the public index, then Add downloads or installs the chosen
 * agent into Watchtower's own folder. `onPrepared` receives the agent once it is ready to run; `onBusyChange` says
 * when one is being fetched, so the wizard can hold navigation until it is done.
 */
export function AcpRegistrySearchStep({
  onPrepared,
  onLocalCommand,
  onBusyChange,
}: {
  readonly onPrepared: (agent: AcpRegistryAgent) => void
  readonly onLocalCommand: () => void
  readonly onBusyChange?: ((busy: boolean) => void) | undefined
}) {
  const { openExternal } = useNativeStore()
  const { instances } = useHarnessInstancesStore()
  const [text, setText] = useState('')
  const settled = useSettledText(text)
  const request = useMemo(() => registrySearchRequest(settled), [settled])
  const registry = useAcpRegistryStore(request)
  const [preparingId, setPreparingId] = useState<string | null>(null)
  const [prepareError, setPrepareError] = useState<string | null>(null)

  const agents = registry.search.data ? selectableRegistryAgents(registry.search.data.agents) : null
  const searching = registry.search.status === 'loading' && agents === null
  const searchError = registry.search.error
  const error = prepareError ?? searchError
  const busy = preparingId !== null

  const add = async (agent: AcpRegistryAgent) => {
    setPrepareError(null)
    setPreparingId(agent.id)
    onBusyChange?.(true)
    const result = await registry.prepare({ agentId: agent.id })
    setPreparingId(null)
    onBusyChange?.(false)
    if (result.ok)
      onPrepared({
        ...agent,
        version: result.value.version,
        distribution: result.value.distribution,
        integrity: result.value.integrity,
      })
    else setPrepareError(result.message)
  }

  return (
    <section className="flex flex-col gap-3" aria-label="ACP Registry">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          />
          <Input
            type="search"
            aria-label="Search ACP Registry"
            placeholder="Search agents…"
            maxLength={ACP_REGISTRY_LIMITS.queryLength}
            id={REGISTRY_SEARCH_INPUT_ID}
            size="sm"
            className="pl-8"
            value={text}
            disabled={busy}
            onChange={event => {
              setPrepareError(null)
              setText(event.target.value)
            }}
            onKeyDown={event => {
              // Escape clears what was typed, or ends an IME composition; only an empty field lets it close the dialog.
              if (event.key !== 'Escape') return
              if (event.nativeEvent.isComposing) {
                event.stopPropagation()
              } else if (text !== '') {
                event.stopPropagation()
                event.preventDefault()
                setPrepareError(null)
                setText('')
              }
            }}
          />
        </div>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onLocalCommand}>
          Configure manually
        </Button>
      </div>

      <div className="sr-only" role="status">
        {searching
          ? 'Searching the ACP Registry.'
          : agents
            ? `${agents.length} compatible ${agents.length === 1 ? 'agent' : 'agents'} found.`
            : ''}
      </div>

      {error !== null && (
        <div className="flex items-start justify-between gap-3">
          <p role="alert" className="text-destructive text-[11.5px] break-words">
            {error}
          </p>
          {prepareError === null && searchError !== null && (
            <Button type="button" variant="outline" size="xs" className="shrink-0" onClick={registry.refresh}>
              <RefreshCw /> Retry
            </Button>
          )}
        </div>
      )}

      {searching && (
        <div className="text-muted-foreground flex min-h-20 items-center justify-center text-[12px]">
          Searching the registry…
        </div>
      )}

      {agents !== null &&
        (agents.length === 0 ? (
          <div className="flex min-h-24 flex-col items-center justify-center rounded-lg border border-dashed px-4 text-center">
            <p className="text-[12.5px] font-medium">No compatible agents found</p>
            <p className="text-muted-foreground mt-1 text-[11.5px]">Try a broader search.</p>
          </div>
        ) : (
          <ScrollArea scrollFade className="max-h-64">
            <ul className="divide-border divide-y pr-2.5">
              {agents.map(agent => (
                <RegistryAgentRow
                  key={agent.id}
                  agent={agent}
                  added={instances !== null && isConfiguredRegistryAgent(instances, agent.id)}
                  preparing={preparingId === agent.id}
                  disabled={busy}
                  onAdd={() => void add(agent)}
                  onAbout={openExternal}
                />
              ))}
            </ul>
          </ScrollArea>
        ))}
    </section>
  )
}

function RegistryAgentRow({
  agent,
  added,
  preparing,
  disabled,
  onAdd,
  onAbout,
}: {
  readonly agent: AcpRegistryAgent
  readonly added: boolean
  readonly preparing: boolean
  readonly disabled: boolean
  readonly onAdd: () => void
  readonly onAbout: (url: string) => void
}) {
  const aboutUrl = agent.website ?? agent.repository
  return (
    <li className="flex min-w-0 items-center justify-between gap-3 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="text-muted-foreground flex size-6 shrink-0 items-center justify-center">
          <HarnessIcon kind={ACP_DRIVER} iconUrl={agent.icon} className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h4 className="text-foreground min-w-0 truncate text-[12.5px] font-medium">{agent.name}</h4>
            {agent.integrity === 'https-only' && (
              <TextTooltip
                label="The registry lists no checksum for this agent, so only the secure connection protects the download."
                trigger={<Badge variant="outline">No checksum</Badge>}
              />
            )}
          </div>
          {agent.description !== '' && (
            <p className="text-muted-foreground mt-0.5 truncate text-[11.5px]">{agent.description}</p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {aboutUrl !== null && (
          <TextTooltip
            label={`About ${agent.name}`}
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`About ${agent.name}`}
                onClick={() => onAbout(aboutUrl)}
              >
                <ExternalLink />
              </Button>
            }
          />
        )}
        <Button
          type="button"
          size="xs"
          variant={preparing ? 'secondary' : 'outline'}
          aria-label={`${added ? 'Already added' : preparing ? registryProgressLabel(agent.distribution) : 'Add'} ${agent.name}`}
          disabled={disabled || added}
          onClick={onAdd}
        >
          {added ? 'Added' : preparing ? registryProgressLabel(agent.distribution) : 'Add'}
        </Button>
      </div>
    </li>
  )
}
