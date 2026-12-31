import type { WebContents } from 'electron'

/** Which machine each window works on; a window that names none works on this one. */
export class WindowMachines {
  readonly #hosts = new WeakMap<WebContents, string>()

  current(window: WebContents): string | null {
    return this.#hosts.get(window) ?? null
  }

  use(window: WebContents, host: string | null): void {
    if (host === null) this.#hosts.delete(window)
    else this.#hosts.set(window, host)
  }
}
