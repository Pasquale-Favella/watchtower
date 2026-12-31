/** Answers what the desktop shell does for a window, for a browser (ADR 0069). */
export const SERVER_BROWSER_PATH = '/browser'
/** Names the machine the page works on; absent for the server's own. */
export const BROWSER_MACHINE_PARAMETER = 'machine'
/** The same after a restart, so an address set up for the phone keeps working. */
export const PREFERRED_PORT = 4780
export const PAIR_PATH = '/pair'
/** Where the page keeps the secret it offers beside its cookie, and the header that carries it. */
export const BROWSER_KEY_STORAGE = 'watchtower.browser.key'
export const BROWSER_KEY_HEADER = 'x-watchtower-key'
