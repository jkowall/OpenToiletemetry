import { sessionHref } from '#source/ui-core/lib/route.ts'

export type TableCell = string | number | { href: string; label: string }

export function sessionCell(id: string) {
  return { href: sessionHref(id), label: 'Open session' }
}
