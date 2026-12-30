/** Replaced by the build. */
declare const WATCHTOWER_CLI_VERSION: string | undefined

export const CLI_VERSION = typeof WATCHTOWER_CLI_VERSION === 'string' ? WATCHTOWER_CLI_VERSION : '0.0.0-dev'
