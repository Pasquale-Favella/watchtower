const two = (value: number) => String(value).padStart(2, '0')

/** Local `YYYY-MM-DD`. */
export const localDateKey = (date: Date): string =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`

/** Local `HH:MM`, on 24 hours like the times in a schedule. */
export const clockTime = (date: Date): string => `${two(date.getHours())}:${two(date.getMinutes())}`
