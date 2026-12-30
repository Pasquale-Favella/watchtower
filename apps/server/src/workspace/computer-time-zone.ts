const reported = () => Intl.DateTimeFormat().resolvedOptions().timeZone as string | undefined
const isKnown = (zone: string | undefined): zone is string => zone !== undefined && zone !== 'Etc/Unknown'

/** Node keeps the time zone it started with; touching `TZ` is what makes it ask the system again. */
export function computerTimeZone(): string {
  if (process.env.TZ === undefined) delete process.env.TZ
  const zone = reported()
  if (isKnown(zone)) return zone
  // Node cannot name a `TZ` such as `:/etc/localtime`, and a schedule without a time zone would never start.
  delete process.env.TZ
  const system = reported()
  return isKnown(system) ? system : 'UTC'
}
