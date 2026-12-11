<script lang="ts">
  import * as Plot from '@observablehq/plot'
  import type { DerivedDataset, MetricDef } from '../../../src/contracts/derived.ts'
  import { baseOptions } from '#source/ui-core/lib/plots.ts'
  import type { Palette } from '#source/ui-core/lib/theme.ts'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import { activityDays, type ActivityDay } from './activity.ts'
  import { COVERAGE_MET } from '../../lib/coverage.ts'

  let { dataset, def }: { dataset: DerivedDataset; def?: MetricDef } = $props()
  const days = $derived(activityDays(dataset, def))
  const rows = $derived(days.map(d => [d.day, d.count === null ? d.reason : String(d.count), d.coverage]))
  function build({ width, palette }: { width: number; palette: Palette }): Element | null {
    if (!days.length) return null
    const observed = days.filter(d => d.count !== null)
    const gaps = days.filter(d => d.count === null)
    const dayLabel = (day: string) => day.slice(8)
    const maximum = Math.max(1, ...observed.map(d => d.count ?? 0))
    return Plot.plot({
      ...baseOptions(palette, width),
      height: 163, marginLeft: 26, marginTop: 15, marginBottom: 25, marginRight: 8,
      y: { domain: [0, maximum], label: null, grid: true, ticks: Math.min(maximum, 4) },
      x: { domain: days.map(d => d.day), label: null, tickSize: 0, tickFormat: dayLabel, padding: .35 },
      marks: [
        Plot.barY(observed, {
          x: 'day', y: 'count', fill: 'var(--accent)', rx: 2,
          fillOpacity: (d: ActivityDay) => d.coverage === COVERAGE_MET ? .9 : .45,
          title: (d: ActivityDay) => `${d.label} · ${d.count} sessions (derived) · ${d.coverage}`,
        }),
        Plot.text(gaps, { x: 'day', y: 0, dy: -8, text: () => '×', fill: 'var(--muted)', title: 'reason' }),
        Plot.ruleY([0], { stroke: 'var(--line)' }),
      ],
    })
  }
</script>

<ChartFrame title="Last 14 days" kind="derived" summary="Recorded sessions by local day. Lighter bars mark days that do not meet the timing coverage check (at least 3 voids, no gap over 6 h while awake). A cross marks a missing count." {build}
  headers={['Day', 'Recorded sessions (derived)', 'Coverage']} {rows} caption="Daily session counts" />
