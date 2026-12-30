import { afterEach, describe, expect, it, vi } from 'vitest'

import { openLinkedChat } from '../src/renderer/app/open-linked-chat.js'

const chat = '7d1f6f0a-5f0e-4c57-9d3c-0f6b1c1f2a01'
const project = '7d1f6f0a-5f0e-4c57-9d3c-0f6b1c1f2a02'

const fakeStorage = () => {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
}

const openPage = (search: string) => {
  const localStorage = fakeStorage()
  const sessionStorage = fakeStorage()
  const replaceState = vi.fn()
  vi.stubGlobal('window', { location: { search }, localStorage, sessionStorage, history: { replaceState } })
  return { opened: openLinkedChat(window), localStorage, sessionStorage, replaceState }
}

afterEach(() => vi.unstubAllGlobals())

describe('a page opened on a chat', () => {
  it('selects the chat on its machine and cleans the address', () => {
    const page = openPage(`?chat=${chat}&project=${project}&machine=homeserver`)
    expect(page.opened).toBe(true)
    expect([...page.sessionStorage.values.values()]).toEqual(['homeserver'])
    expect(page.localStorage.getItem('watchtower.workspace.navigation.v1:homeserver')).toContain(chat)
    expect(page.replaceState).toHaveBeenCalledWith(null, '', '/')
  })

  it('leaves the last selection alone without a valid link', () => {
    const page = openPage(`?chat=${chat}&project=${project}&machine=-oProxyCommand`)
    expect(page.opened).toBe(false)
    expect(page.localStorage.values.size).toBe(0)
  })
})
