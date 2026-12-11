/** Hash routing without a router dependency. Pure parse and build; the store lives in stores.ts. */

export type RouteName =
  | 'overview'
  | 'timeline'
  | 'trends'
  | 'flow'
  | 'hydration'
  | 'stool'
  | 'session'
  | 'glossary'
  | 'playground'
  | 'context'

export interface Route {
  name: RouteName
  /** session id for #/session/<id> */
  id?: string
  /** optional query, e.g. #/trends?m=urine.day.volume */
  query: Record<string, string>
  /**
   * Set when the path names no known page (including names that only exist on
   * Object.prototype, such as "constructor"). `name` is then 'overview' for callers that
   * ignore this field; the dashboard renders its not-found view instead.
   */
  notFound?: string
}

export const NAV: readonly { name: RouteName; path: string; label: string }[] = [
  { name: 'overview', path: '/', label: 'Overview' },
  { name: 'timeline', path: '/timeline', label: 'Timeline' },
  { name: 'trends', path: '/trends', label: 'Trends' },
  { name: 'flow', path: '/flow', label: 'Flow lab' },
  { name: 'hydration', path: '/hydration', label: 'Hydration' },
  { name: 'stool', path: '/stool', label: 'Stool ledger' },
  { name: 'playground', path: '/playground', label: 'Playground' },
  { name: 'context', path: '/context', label: 'Context' },
  { name: 'glossary', path: '/metrics', label: 'Metrics' },
]

// A null-prototype map read only through own-property checks: '#/constructor' or
// '#/__proto__' must never resolve to an inherited member (ui-02).
const SIMPLE: Readonly<Record<string, RouteName>> = Object.assign(Object.create(null) as Record<string, RouteName>, {
  timeline: 'timeline',
  trends: 'trends',
  flow: 'flow',
  hydration: 'hydration',
  stool: 'stool',
  metrics: 'glossary',
  playground: 'playground',
  context: 'context',
})

/** Parse a location hash such as "#/session/abc" or "#/trends?m=urine.day.volume". Never throws. */
export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '')
  const [pathPart = '', queryPart = ''] = raw.split('?', 2)
  const query: Record<string, string> = {}
  for (const pair of queryPart.split('&')) {
    if (!pair) continue
    const [k = '', v = ''] = pair.split('=', 2)
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    try {
      query[decodeURIComponent(k)] = decodeURIComponent(v)
    } catch {
      // malformed escape: ignore this pair
    }
  }
  const segments = pathPart.split('/').filter((s) => s !== '')
  const first = segments[0]
  if (first === undefined) return { name: 'overview', query }
  if (first === 'session') {
    const rest = segments.slice(1).join('/')
    if (rest === '') return { name: 'overview', query }
    try {
      return { name: 'session', id: decodeURIComponent(rest), query }
    } catch {
      return { name: 'session', id: rest, query }
    }
  }
  const name = Object.hasOwn(SIMPLE, first) ? SIMPLE[first] : undefined
  if (typeof name === 'string') return { name, query }
  return { name: 'overview', query, notFound: pathPart }
}

export function sessionHref(id: string): string {
  return `#/session/${encodeURIComponent(id)}`
}

export function trendHref(metricId: string): string {
  return `#/trends?m=${encodeURIComponent(metricId)}`
}
