import type { Component } from 'svelte'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import type { RouteName } from '#source/ui-core/lib/route.ts'
import { NAV } from '#source/ui-core/lib/route.ts'

export { sessionHref, trendHref, parseHash } from '#source/ui-core/lib/route.ts'
export interface ViewProps {
  dataset: DerivedDataset
  id?: string
  query: Record<string, string>
}
type ViewLoader = () => Promise<{ default: Component<ViewProps> }>
export const routes: Record<RouteName, ViewLoader> = {
  overview: () => import('./views/overview/index.svelte'),
  session: () => import('./views/session/index.svelte'),
  timeline: () => import('./views/timeline/index.svelte'),
  trends: () => import('./views/trends/index.svelte'),
  flow: () => import('./views/flow/index.svelte'),
  hydration: () => import('./views/hydration/index.svelte'),
  stool: () => import('./views/stool/index.svelte'),
  playground: () => import('./views/playground/index.svelte'),
  context: () => import('./views/context/index.svelte'),
  glossary: () => import('./views/metrics/index.svelte'),
}

type NavGroup = 'Workspace' | 'Analysis' | 'Tools'
const groups: Record<Exclude<RouteName, 'session'>, NavGroup> = {
  overview: 'Workspace', timeline: 'Workspace', trends: 'Workspace',
  flow: 'Analysis', hydration: 'Analysis', stool: 'Analysis',
  playground: 'Tools', context: 'Tools', glossary: 'Tools',
}
export const navigation = (['Workspace', 'Analysis', 'Tools'] as const).map((label) => ({
  label,
  links: NAV.filter((link) => link.name !== 'session' && groups[link.name] === label),
}))
export function routeTitle(name: RouteName | 'firstrun' | null): string {
  if (name === 'firstrun') return 'Setup'
  if (name === null) return 'Page not found'
  return NAV.find((link) => link.name === name)?.label ?? 'Session'
}
