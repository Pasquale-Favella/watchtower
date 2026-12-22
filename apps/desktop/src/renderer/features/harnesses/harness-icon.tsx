import { Bot } from 'lucide-react'
import { type ComponentType, useId, useState } from 'react'
import { GenIcon, type IconBaseProps, type IconTree } from 'react-icons'
import {
  SiClaudecode,
  SiCline,
  SiCursor,
  SiGithubcopilot,
  SiGooglegemini,
  SiMoonshotai,
  SiOpencode,
  SiQwen,
  SiX,
} from 'react-icons/si'

import CodexLogo from '@/renderer/assets/images/harness-codex.json'
import DroidLogo from '@/renderer/assets/images/harness-droid.json'
import PiLogo from '@/renderer/assets/images/harness-pi.json'
import { resolveAcpRegistryIconUrl } from '@/renderer/features/harnesses/acp-registry-icon-url'

/**
 * Vendored because Simple Icons retired the OpenAI mark (path from v11, CC0). Factory's and Pi's marks are reduced from
 * their official favicons, without backgrounds and fixed fills.
 */
const codexTree: IconTree = {
  ...CodexLogo,
  attr: { ...CodexLogo.attr, viewBox: '0 0 24 24' },
}
const droidTree: IconTree = {
  ...DroidLogo,
  attr: { ...DroidLogo.attr, viewBox: '0 0 508 508' },
}
const piTree: IconTree = {
  ...PiLogo,
  // The official badge has a large dark background; crop to the mark.
  attr: { ...PiLogo.attr, viewBox: '145 145 510 510' },
}
const CodexIcon = (props: IconBaseProps) => GenIcon(codexTree)(props)
const DroidIcon = (props: IconBaseProps) => GenIcon(droidTree)(props)
const PiIcon = (props: IconBaseProps) => GenIcon(piTree)(props)

/** Redrawn silhouette: the official art is a multi-colour raster and cannot inherit `currentColor`. */
function AntigravityGlyph({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 128 128" fill="currentColor" className={className} aria-hidden>
      <path d="M3 116C20 102 38 4 64 4s44 98 61 112q2 5-4 5h-11q-4 0-4-3C94 94 82 66 64 66S34 94 18 118q0 3-4 3H7q-6 0-4-5Z" />
    </svg>
  )
}

function AcpRegistryGlyph({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="3" y="4" width="7" height="7" rx="2" />
      <rect x="14" y="13" width="7" height="7" rx="2" />
      <path d="M10 7.5h4a3 3 0 0 1 3 3V13" />
    </svg>
  )
}

/**
 * Kinds without a verified monochrome glyph fall back to `Bot`: goose has only a full-colour illustration, kilo-code
 * only a PNG. New kinds can come from registry files (ADR 0016), so an unknown one must still render.
 */
const HARNESS_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  antigravity: AntigravityGlyph,
  'acp-registry': AcpRegistryGlyph,
  claude: SiClaudecode,
  cline: SiCline,
  codex: CodexIcon,
  copilot: SiGithubcopilot,
  cursor: SiCursor,
  droid: DroidIcon,
  gemini: SiGooglegemini,
  grok: SiX,
  kimi: SiMoonshotai,
  opencode: SiOpencode,
  pi: PiIcon,
  qwen: SiQwen,
}

/** Remote images cannot inherit `currentColor`, so an SVG filter recolours the alpha channel. */
function AcpRegistryAgentImage({ url, className }: { readonly url: string; readonly className?: string | undefined }) {
  const filterId = useId()
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (failedUrl === url) return <AcpRegistryGlyph className={className} />
  return (
    <>
      <svg aria-hidden focusable="false" className="pointer-events-none absolute size-0">
        <defs>
          <filter id={filterId} colorInterpolationFilters="sRGB">
            <feFlood floodColor="currentColor" />
            <feComposite in2="SourceAlpha" operator="in" />
          </filter>
        </defs>
      </svg>
      <img
        alt=""
        src={url}
        decoding="async"
        referrerPolicy="no-referrer"
        className={className}
        style={{ filter: `url(#${filterId})` }}
        onError={() => setFailedUrl(url)}
      />
    </>
  )
}

/** `iconUrl` is only used when it passes `resolveAcpRegistryIconUrl`. */
export function HarnessIcon({
  kind,
  className,
  iconUrl,
}: {
  kind: string
  className?: string
  iconUrl?: string | null | undefined
}) {
  const remote = resolveAcpRegistryIconUrl(iconUrl)
  if (remote !== null) return <AcpRegistryAgentImage url={remote} className={className} />
  const Icon = HARNESS_ICONS[kind] ?? Bot
  return <Icon className={className} aria-hidden />
}
