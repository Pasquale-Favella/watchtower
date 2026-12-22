import * as Arr from 'effect/Array'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { parseVersion } from './versions.js'

/** Parsers for the latest version the user's own package manager reports (ADR 0048 §4). */

const nonEmpty = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const outdatedEntry = Schema.Struct({ latest: Schema.optional(Schema.String) })
// npm lists a package as an array when a nested copy is outdated too. Every row names the same latest version.
const decodeOutdated = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Union([Schema.Array(outdatedEntry), outdatedEntry]))),
)

export type OutdatedAnswer =
  /** The manager names a newer release. */
  | { readonly _tag: 'newer'; readonly version: string }
  /** The manager answered and has nothing newer: the installed version is the latest. */
  | { readonly _tag: 'current' }
  /** No usable answer (registry error, unparsable output). */
  | { readonly _tag: 'unknown' }

/** `npm outdated -g --json <pkg>` and `pnpm outdated -g --format json <pkg>`: `{}` when current,
 *  `{ "<pkg>": { latest } }` (or an array of those) when behind, `{ "error": ... }` when the registry failed. */
export function parseOutdatedJson(output: string, packageName: string): OutdatedAnswer {
  const trimmed = output.trim()
  if (trimmed === '') return { _tag: 'unknown' }
  const decoded = decodeOutdated(trimmed)
  if (Option.isNone(decoded) || 'error' in decoded.value) return { _tag: 'unknown' }
  const entry = decoded.value[packageName]
  if (!entry) return { _tag: Object.keys(decoded.value).length === 0 ? 'current' : 'unknown' }
  const version = nonEmpty(Arr.ensure(entry)[0]?.latest)
  return version ? { _tag: 'newer', version } : { _tag: 'unknown' }
}

const decodeNpmView = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Schema.String, Schema.Tuple([Schema.String])])),
)

/** `npm view --json <pkg>@latest version`: a string, or an array holding it. */
export function parseNpmView(output: string): string | null {
  const decoded = Option.getOrElse(decodeNpmView(output.trim()), () => '')
  return parseVersion(Arr.ensure(decoded)[0] ?? '')
}

/** `choco search <id> --exact --limit-output` prints `<id>|<version>` for a match and nothing otherwise. */
export function parseChocolateySearch(output: string, packageId: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const [id, version] = line.trim().split('|')
    if (id?.toLowerCase() === packageId.toLowerCase()) return parseVersion(version ?? '')
  }
  return null
}

/** `bun outdated -g <pkg>` prints a table; the `Latest` column (5th cell) is what `@latest` installs. */
export function parseBunOutdated(output: string, packageName: string): OutdatedAnswer {
  for (const line of output.split(/\r?\n/)) {
    const cells = line.split('|').map(cell => cell.trim())
    if (cells.length >= 6 && cells[1] === packageName) {
      const version = nonEmpty(cells[4]?.replace(/ \*$/, ''))
      return version ? { _tag: 'newer', version } : { _tag: 'unknown' }
    }
  }
  return { _tag: 'unknown' }
}

const decodeYarnInfo = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String, data: Schema.String })),
)

/** Yarn Classic writes its response as a JSON line with type "inspect". */
export function parseYarnInfo(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const decoded = decodeYarnInfo(line)
    if (Option.isSome(decoded) && decoded.value.type === 'inspect') return parseVersion(decoded.value.data)
  }
  return null
}

const decodeBrewInfo = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      formulae: Schema.optional(
        Schema.Array(
          Schema.Struct({ versions: Schema.optional(Schema.Struct({ stable: Schema.optional(Schema.String) })) }),
        ),
      ),
      casks: Schema.optional(Schema.Array(Schema.Struct({ version: Schema.optional(Schema.String) }))),
    }),
  ),
)

/** `brew info --json=v2 [--cask] <name>`. A cask `version` may carry a build suffix after a comma. */
export function parseBrewInfo(output: string, kind: 'formula' | 'cask'): string | null {
  const decoded = decodeBrewInfo(output)
  if (Option.isNone(decoded)) return null
  const raw =
    kind === 'formula'
      ? decoded.value.formulae?.[0]?.versions?.stable
      : decoded.value.casks?.[0]?.version?.split(',', 1)[0]
  const version = nonEmpty(raw)
  return version === 'latest' ? null : version
}
