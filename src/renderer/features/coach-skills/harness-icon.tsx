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
import { resolveAcpRegistryIconUrl } from '@/renderer/features/coach-skills/acp-registry-icon-url'

/** Vendored brand marks, rendered through react-icons' `GenIcon` from raw
 *  icon-tree JSONs in `assets/images` — the same pattern as the Watchtower
 *  brand mark (`WatchtowerIcon`). No new dependency, same monochrome
 *  `currentColor` rendering as the Simple Icons glyphs below:
 *  - codex: the OpenAI "blossom" (CC0 path from Simple Icons v11 — the mark
 *    was retired upstream, so the last published geometry is vendored here).
 *  - droid: Factory's mark, reduced from the official favicon (background +
 *    fixed fills stripped so it inherits the theme color).
 *  - pi: Pi Coding Agent's badge, reduced from the official favicon
 *    (background + fixed fills stripped so it inherits the theme color). */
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
  // The official badge includes a large dark square background. Crop to the
  // mark so it fills the same compact rail slot as the other harness icons.
  attr: { ...PiLogo.attr, viewBox: '145 145 510 510' },
}
const CodexIcon = (props: IconBaseProps) => GenIcon(codexTree)(props)
const DroidIcon = (props: IconBaseProps) => GenIcon(droidTree)(props)
const PiIcon = (props: IconBaseProps) => GenIcon(piTree)(props)

/** Brand glyph per harness kind (Simple Icons via react-icons, the same
 *  dependency the Watchtower brand mark already uses, plus three vendored
 *  marks above). Kinds without an obtainable monochrome brand glyph — goose
 *  (only a full-color illustration exists upstream), kilo-code (PNG only) —
 *  and any future kind from a new
 *  registry spec file fall back to the neutral lucide `Bot`: the harness
 *  registry is data-driven (ADR 0016), so an unknown kind must still render
 *  instead of breaking the rail. A wrong brand mark would be worse than the
 *  fallback, so additions need a verified source (see the JSON comments). */
/** Antigravity has no obtainable monochrome brand glyph, so Watchtower draws a neutral one: an orbit ring with an
 *  upward chevron. Same stroke style as the lucide icons beside it. */
function AntigravityGlyph({ className }: { readonly className?: string }) {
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
      <circle cx="12" cy="12" r="9" />
      <path d="m8 14 4-5 4 5" />
    </svg>
  )
}

/** External ACP agents: two linked nodes, a neutral mark for the protocol rather than any one agent. */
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

/** A registry agent's own icon. Remote images cannot inherit `currentColor`, so the alpha channel is recoloured with
 *  a local SVG filter. Falls back to the neutral ACP glyph until it loads or when it fails. */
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

/** The harness glyph — brand icon where one exists, neutral bot otherwise.
 *  Inherits `currentColor`; size it with a `size-*` class like any lucide icon. `iconUrl` is an ACP Registry agent
 *  icon and is only used when it passes `resolveAcpRegistryIconUrl`. */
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
