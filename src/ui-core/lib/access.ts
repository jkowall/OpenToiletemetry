/**
 * The per-run access key of "opentoiletemetry serve", on the page side.
 *
 * "serve" prints http://127.0.0.1:<port>/#k=<key>. A URL fragment is never sent to any
 * server. Before the hash router reads the address, this module:
 *
 *  1. reads the key from a fragment of exactly the form #k=<key>;
 *  2. keeps it in sessionStorage, which is isolated per origin (so per port: another
 *     server on 127.0.0.1 can never read it) and survives a reload of this tab;
 *  3. removes the fragment from the address bar with history.replaceState, so the
 *     router sees a plain address and the key is not shown on screen;
 *  4. hands it out as the X-OTM-Key header for the page's own same-origin /data/*
 *     requests (dataset and context loaders), and nowhere else.
 *
 * The browser may still keep the printed address in its history; the key in it stops
 * working when that serve run ends. A tab opened without the key gets 401 from /data/*
 * and shows the locked state. On the Vite dev server and the public demo there is no key
 * and no header is sent.
 */

export const ACCESS_KEY_HEADER = 'X-OTM-Key'
export const ACCESS_KEY_STORAGE = 'opentoiletemetry.serve.key'

/** The key of a fragment of exactly the form #k=<key> (base64url, 16 to 256 chars), else null. */
export function keyFromHash(hash: string): string | null {
  const m = /^#k=([A-Za-z0-9_-]{16,256})$/.exec(hash)
  return m ? m[1]! : null
}

/** The parts of a browser window this module touches; injectable for tests. */
export interface AccessWindow {
  location: { hash: string; pathname: string; search: string; reload?: () => void }
  history: { state: unknown; replaceState: (data: unknown, unused: string, url?: string) => void }
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>
  addEventListener?: (type: 'hashchange', listener: () => void) => void
}

/**
 * Move a #k=<key> fragment into sessionStorage and remove it from the address. Returns
 * true when a key was captured. Never throws (storage can be disabled).
 */
export function captureAccessKey(win: AccessWindow): boolean {
  const key = keyFromHash(win.location.hash)
  if (key === null) return false
  try {
    win.sessionStorage.setItem(ACCESS_KEY_STORAGE, key)
  } catch {
    // Storage disabled: the page shows the locked state; the fragment is still removed.
  }
  try {
    win.history.replaceState(win.history.state, '', win.location.pathname + win.location.search)
  } catch {
    // Nothing else to do: the router treats an unknown hash as a missing page.
  }
  return true
}

/** The stored key of this tab, or null. */
export function storedAccessKey(win: Pick<AccessWindow, 'sessionStorage'> | undefined): string | null {
  if (!win) return null
  try {
    const v = win.sessionStorage.getItem(ACCESS_KEY_STORAGE)
    return v !== null && /^[A-Za-z0-9_-]{16,256}$/.test(v) ? v : null
  } catch {
    return null
  }
}

/** Headers for a same-origin /data/* request: the key when this tab holds one, else none. */
export function accessHeaders(win: Pick<AccessWindow, 'sessionStorage'> | undefined = browserWindow()): Record<string, string> {
  const key = storedAccessKey(win)
  return key === null ? {} : { [ACCESS_KEY_HEADER]: key }
}

/**
 * Capture now, and again when the printed address is pasted into a tab that already shows
 * this dashboard (a fragment change fires hashchange, not a load). After a later capture
 * the page reloads so it reads the data with the key.
 */
export function installAccessKeyCapture(win: AccessWindow): void {
  captureAccessKey(win)
  win.addEventListener?.('hashchange', () => {
    if (captureAccessKey(win)) win.location.reload?.()
  })
}

function browserWindow(): AccessWindow | undefined {
  const w = globalThis as unknown as Partial<AccessWindow>
  if (!w.location || !w.history || typeof w.history.replaceState !== 'function') return undefined
  try {
    if (!w.sessionStorage) return undefined
  } catch {
    return undefined
  }
  return w as AccessWindow
}

// Runs when the loaders are first imported, which is before the app mounts and so before
// the router subscribes to the hash.
const here = browserWindow()
if (here) installAccessKeyCapture(here)
