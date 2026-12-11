/** Browser-bound stores: location hash and colour scheme. Kept apart so pure helpers stay testable. */
import { readable } from 'svelte/store'
import { parseHash } from './route.ts'
import type { Route } from './route.ts'

export const route = readable<Route>(parseHash(globalThis.location?.hash ?? ''), (set) => {
  const update = (): void => set(parseHash(globalThis.location.hash))
  update()
  globalThis.addEventListener('hashchange', update)
  return () => globalThis.removeEventListener('hashchange', update)
})

export const darkMode = readable<boolean>(false, (set) => {
  const mq = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
  if (!mq) return
  const update = (): void => set(mq.matches)
  update()
  mq.addEventListener('change', update)
  return () => mq.removeEventListener('change', update)
})
