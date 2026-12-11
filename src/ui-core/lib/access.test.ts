import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACCESS_KEY_HEADER,
  ACCESS_KEY_STORAGE,
  accessHeaders,
  captureAccessKey,
  installAccessKeyCapture,
  keyFromHash,
  storedAccessKey,
  type AccessWindow,
} from './access.ts'
import { DataLockedError, loadDataset } from './data.ts'
import { loadContext } from './context.ts'

const KEY = 'TESTKEY_' + 'a'.repeat(35)

function fakeWindow(hash: string, path = '/', search = '') {
  const store = new Map<string, string>()
  const listeners: (() => void)[] = []
  const replaced: string[] = []
  const reloads = { n: 0 }
  const win: AccessWindow = {
    location: { hash, pathname: path, search, reload: () => void reloads.n++ },
    history: {
      state: null,
      replaceState: (_d, _u, url) => {
        replaced.push(String(url))
        win.location.hash = ''
      },
    },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    addEventListener: (_t, l) => void listeners.push(l),
  }
  return { win, store, replaced, reloads, fire: () => listeners.forEach((l) => l()) }
}

afterEach(() => vi.unstubAllGlobals())

describe('keyFromHash', () => {
  it('reads only a fragment of exactly the form #k=<key>', () => {
    expect(keyFromHash(`#k=${KEY}`)).toBe(KEY)
    for (const h of ['', '#/', '#/session/SE-1', `#/k=${KEY}`, `#k=${KEY}&x=1`, '#k=short', `#K=${KEY}`, `#k=${KEY}<`]) {
      expect(keyFromHash(h), h).toBeNull()
    }
  })
})

describe('captureAccessKey', () => {
  it('moves the key into sessionStorage and removes it from the address, keeping path and query', () => {
    const f = fakeWindow(`#k=${KEY}`, '/', '?x=1')
    expect(captureAccessKey(f.win)).toBe(true)
    expect(f.store.get(ACCESS_KEY_STORAGE)).toBe(KEY)
    expect(f.replaced).toEqual(['/?x=1'])
    expect(f.win.location.hash).toBe('')
    expect(storedAccessKey(f.win)).toBe(KEY)
  })

  it('leaves hash routes alone', () => {
    const f = fakeWindow('#/session/SE-00000000-0000-4000-8000-000000000000')
    expect(captureAccessKey(f.win)).toBe(false)
    expect(f.replaced).toEqual([])
    expect(f.store.size).toBe(0)
  })

  it('never throws when storage is disabled, and still clears the address', () => {
    const f = fakeWindow(`#k=${KEY}`)
    f.win.sessionStorage = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(captureAccessKey(f.win)).toBe(true)
    expect(f.replaced).toEqual(['/'])
    expect(storedAccessKey(f.win)).toBeNull()
  })

  it('a pasted address in an open tab is captured on hashchange and the page reloads', () => {
    const f = fakeWindow('#/trends')
    installAccessKeyCapture(f.win)
    expect(f.reloads.n).toBe(0)
    f.win.location.hash = `#k=${KEY}`
    f.fire()
    expect(f.store.get(ACCESS_KEY_STORAGE)).toBe(KEY)
    expect(f.reloads.n).toBe(1)
    f.win.location.hash = '#/overview'
    f.fire()
    expect(f.reloads.n).toBe(1)
  })
})

describe('the loaders send the key only as X-OTM-Key', () => {
  function stubBrowser(key: string | null) {
    const store = new Map<string, string>()
    if (key !== null) store.set(ACCESS_KEY_STORAGE, key)
    vi.stubGlobal('location', { hash: '', pathname: '/', search: '' })
    vi.stubGlobal('history', { state: null, replaceState: () => {} })
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} })
  }

  it('accessHeaders is empty without a stored key (dev server, public demo)', () => {
    stubBrowser(null)
    expect(accessHeaders()).toEqual({})
    stubBrowser(KEY)
    expect(accessHeaders()).toEqual({ [ACCESS_KEY_HEADER]: KEY })
  })

  it('loadDataset and loadContext put the key in the header, never in the URL', async () => {
    stubBrowser(KEY)
    const seen: { url: string; headers: Record<string, string> }[] = []
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
    await expect(loadDataset(undefined, fetchFn)).rejects.toThrow()
    await loadContext(undefined, fetchFn)
    expect(seen).toHaveLength(2)
    for (const s of seen) {
      expect(s.headers[ACCESS_KEY_HEADER]).toBe(KEY)
      expect(s.url).not.toContain(KEY)
    }
  })

  it('a 401 is the locked state, which points to the printed 127.0.0.1 address', async () => {
    stubBrowser(null)
    const fetchFn = (async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch
    const err = await loadDataset(undefined, fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DataLockedError)
    expect((err as Error).message).toContain('http://127.0.0.1:<port>/#k=')
    const ctx = await loadContext(undefined, fetchFn)
    expect(ctx.status).toBe('none')
  })
})
