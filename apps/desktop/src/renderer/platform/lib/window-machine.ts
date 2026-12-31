/** Survives a reload and ends with the window, like the choice the shell keeps. */
const KEY = 'watchtower.window.machine'

/** Read before the first connection, so what a window stores about a machine never mixes with another's. */
export function storedWindowMachine(): string | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** Chats, projects and agents exist on one machine only, so each keeps its own copy of what a window saves about them. */
export const machineStorageKey = (key: string, machine: string | null = storedWindowMachine()): string =>
  machine === null ? key : `${key}:${machine}`

const OPENS_CHAT = 'watchtower.window.opens-chat'

/** For the reload that follows: on a phone the chat shows instead of the list. */
export function openChatAfterReload(): void {
  try {
    window.sessionStorage.setItem(OPENS_CHAT, 'true')
  } catch {
    // The list shows first.
  }
}

/** Answers once. */
export function takeOpensChat(page: Window): boolean {
  try {
    const opens = page.sessionStorage.getItem(OPENS_CHAT) !== null
    page.sessionStorage.removeItem(OPENS_CHAT)
    return opens
  } catch {
    return false
  }
}

export function storeWindowMachine(host: string | null): void {
  try {
    if (host === null) window.sessionStorage.removeItem(KEY)
    else window.sessionStorage.setItem(KEY, host)
  } catch {
    // Without storage the window opens the machine's new chat instead of its last one.
  }
}
