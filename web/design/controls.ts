export interface Choice { value: string; label: string }

/** Roving focus for a horizontal tablist. Other keys retain their native behavior. */
export function nextTab(key: string, index: number, count: number): number | null {
  if (count <= 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowRight') return (index + 1) % count
  if (key === 'ArrowLeft') return (index + count - 1) % count
  return null
}
