/** Node keeps the time zone it started with; touching `TZ` is what makes it ask the system again. */
export function computerTimeZone(): string {
  if (process.env.TZ === undefined) delete process.env.TZ
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}
