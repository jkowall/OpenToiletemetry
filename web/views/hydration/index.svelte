<script lang="ts">
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { fmtDay, fmtHour, fmtNumber, OSMOLALITY_UNIT_HEDGED } from '#source/ui-core/lib/format.ts'
  import { lastDays } from '#source/ui-core/lib/shape.ts'
  import Badge from '../../design/Badge.svelte'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import Segmented from '../../design/Segmented.svelte'
  import { sessionCell } from '../../lib/table.ts'
  import { NO_FLOW_WITH_STOOL } from '../../lib/coverage.ts'
  import { blockMedians, cell, colourSamples, countSeries, dailySignal, opticalReadings, signals } from './hydration.ts'
  import { plotColours, plotCounts, plotOptical, plotSignal } from './plots.ts'

  let { dataset }: { dataset: DerivedDataset } = $props()
  let range = $state('30')
  let channel = $state<string>(signals[0].id)
  const selected = $derived(signals.find(s => s.id === channel) ?? signals[0])
  const days = $derived(lastDays(dataset, range === 'all' ? null : Number(range)))
  const inWindow = $derived(new Set(days.map(d => d.day)))
  const fullSignal = $derived(dailySignal(dataset, selected))
  const series = $derived(fullSignal.filter(d => inWindow.has(d.day)))
  const available = $derived(series.filter(d => d.value !== null))
  const latest = $derived(available.at(-1))
  const counts = $derived(countSeries(dataset, days))
  const swatches = $derived(colourSamples(dataset, inWindow))
  const readings = $derived(opticalReadings(dataset, inWindow))
  const blocks = $derived(blockMedians(readings))
  const hasDerivedOptical = $derived(readings.some(r => r.kind === 'derived' && r.value !== null))
  const complete = $derived(days.filter(d => d.coverageOk && !d.inGap).length)
  const missing = $derived(series.length - available.length)
  const rangeLabel = $derived(days.length ? `${fmtDay(days[0]!.day)} to ${fmtDay(days.at(-1)!.day)}` : '')
  const signalRows = $derived(series.map(d => {
    const reason = d.n < 7 ? 'Fewer than seven preceding days with a value.' : 'No usable baseline supplied.'
    return [d.day, cell(d.value, d.reason, selected.digits), cell(d.median, reason, selected.unit === 'mL' ? 0 : selected.digits),
      d.lo === null || d.hi === null ? reason : `${fmtNumber(d.lo, selected.digits)} to ${fmtNumber(d.hi, selected.digits)}`]
  }))
  const countRows = $derived(counts.map(d => [d.day, cell(d.total, d.totalReason), cell(d.awake, d.splitReason), cell(d.night, d.splitReason)]))
  const colourRows = $derived(swatches.map(d => [d.day, fmtHour(d.hour), d.rank, d.hex, sessionCell(d.sessionId)]))
  const opticalRows = $derived([
    ...blocks.map(b => [b.label, 'Block median', cell(b.value, 'No observations in this block.'), b.value === null ? '' : 'derived', b.n]),
    ...readings.map(r => [`${r.day} · ${fmtHour(r.hour)}`, 'Void', cell(r.value, r.reason), r.value === null ? '' : r.kind, '', sessionCell(r.sessionId)]),
  ])
</script>

<div class="hydration">
  <header class="head">
    <div><h1>Hydration</h1><p>Device-captured voids, daily coverage and optical readings.</p></div>
    {#if dataset.days.length}
      <label>Observation window
        <select bind:value={range}>
          <option value="14">Last 14 days</option><option value="30">Last 30 days</option>
          <option value="60">Last 60 days</option><option value="all">Full record</option>
        </select>
      </label>
    {/if}
  </header>

  {#if !days.length}
    <EmptyState title="No daily records" detail="Hydration charts need local day records from the dataset." />
  {:else}
    <dl class="instruments">
      <div><dt>Days meeting coverage</dt><dd>{complete}<small> of {days.length}</small> <Badge kind="derived" /></dd><p>{rangeLabel}</p></div>
      <div><dt>Voids with recorded colour</dt><dd>{swatches.length}<small> of {readings.length}</small> <Badge kind="derived" /></dd><p>Individual voids in this window</p></div>
      <div><dt>Latest available {selected.control.toLowerCase()}</dt><dd>{#if latest}{fmtNumber(latest.value, selected.digits)}{#if selected.control !== 'Osmolality'}<small> {selected.unit}</small>{/if} <Badge kind="derived" />{:else}<small>Unavailable</small>{/if}</dd>
        <p>{latest ? fmtDay(latest.day) : 'No daily value in this window.'}{#if latest && selected.control === 'Osmolality'} · {OSMOLALITY_UNIT_HEDGED}{/if}</p></div>
    </dl>

    <div class="analysis">
      <div class="signal-control">
        <Segmented label="Daily series" options={signals.map(s => ({value: s.id, label: s.control}))} bind:value={channel} />
      </div>
      <div class="daily">
        <ChartFrame title={selected.title} kind="derived" build={ctx => plotSignal(ctx, selected, series, dataset.epochs)}
          summary={`${available.length} of ${series.length} days have a value (derived). ${missing ? 'Crosses mark gaps. The table gives the reason for each.' : 'Every day in this window has a value.'} ${selected.control === 'Volume' ? 'Daily volume requires adequate coverage and a volume for every recorded void. ' + NO_FLOW_WITH_STOOL + ' A day with a visit that has both stool and urination therefore has no volume total; when the day meets timing coverage, the table names that cause.' : selected.control === 'Osmolality' ? 'Each day uses the available optical estimates (' + OSMOLALITY_UNIT_HEDGED + ').' : 'CIELAB b* computed from the colour of each recorded sample increases with yellowness.'} The dashed line is the median of the preceding 28 days. Shading spans two scaled median absolute deviations (derived).`}
          headers={['Local day', `Daily value · ${selected.unit} (derived)`, 'Rolling median (derived)', 'Personal band (derived)']}
          rows={signalRows} />
      </div>
      <div class="counts">
        <ChartFrame title="Voids by day and night" kind="derived" build={ctx => plotCounts(ctx, counts)}
          summary={`The lower segment counts daytime voids. The upper segment counts voids from sessions starting in the sleep window (${dataset.settings.sleepWindow.start} to ${dataset.settings.sleepWindow.end}, local time). An outline alone means the split is unavailable. Crosses mark withheld totals.`}
          headers={['Local day', 'Total (derived)', 'Day (derived)', 'Night (derived)']} rows={countRows} />
      </div>
    </div>

    <div class="observations">
      <div class="colour">
        <ChartFrame title="Void colour ribbon" kind={swatches.length ? 'measured' : undefined} build={ctx => plotColours(ctx, swatches, counts)}
          summary={swatches.length ? 'Read each day from the earliest colour sample at the bottom. Select a swatch to open its session. The daily series shows b* computed from the colour (derived).' : 'No voids with a recorded colour in this window.'}
          headers={['Local day', 'Local time', 'Sample order (derived)', 'Colour hex (measured)', 'Session']} rows={colourRows} />
      </div>
      <div class="optical">
        <ChartFrame title="Osmolality by time of day" build={ctx => plotOptical(ctx, readings, blocks)}
          summary={`Circles show device optical estimates per void (measured). ${hasDerivedOptical ? 'Squares show derived readings. ' : ''}Median per 3-hour block (derived) appears as a horizontal line. Units are ${OSMOLALITY_UNIT_HEDGED}. Select a reading to open its session.`}
          headers={['Local time or block', 'Observation', `Estimate (${OSMOLALITY_UNIT_HEDGED})`, 'Provenance', 'Voids in block (derived)', 'Session']} rows={opticalRows} />
      </div>
    </div>
  {/if}
</div>

<style>
  .hydration { display: grid; gap: clamp(1rem,2vw,1.8rem); min-width: 0; }
  .head { display: flex; justify-content: space-between; align-items: end; flex-wrap: wrap; gap: 1rem; }
  .head p { margin-top: .48rem; color: var(--muted); }
  .head label { display: grid; gap: .25rem; color: var(--muted); font-size: .78rem; }
  select { color: var(--text); }
  .instruments { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); margin: 0; border-block: 1px solid var(--line); }
  .instruments > div { padding: .92rem 1rem .95rem 0; }
  .instruments > div + div { border-inline-start: 1px solid var(--line-soft); padding-inline-start: 1rem; }
  dt,.instruments p { color: var(--muted); font-size: .76rem; }
  dd { display: flex; align-items: baseline; flex-wrap: wrap; gap: .2rem .45rem; margin: .28rem 0 .1rem; font: 500 clamp(1.35rem,2.2vw,2.1rem)/1.25 var(--mono); }
  dd small { color: var(--muted); font-size: .55em; letter-spacing: -.02em; white-space: nowrap; }
  dd :global(.badge) { letter-spacing: normal; }
  .analysis,.observations { display: grid; gap: .85rem; min-width: 0; }
  .signal-control { grid-column: 1/-1; }
  .daily,.counts,.optical,.colour { min-width: 0; }
  .hydration :global(.plot svg) { --plot-background: var(--surface); }
  .daily :global(.plot) { min-height: 245px; }
  .counts :global(.plot) { min-height: 210px; }
  .colour :global(.plot) { min-height: 215px; }
  .optical :global(.plot) { min-height: 255px; }
  @media(min-width: 1120px) {
    .analysis { grid-template-columns: minmax(0,1.45fr) minmax(0,1fr); align-items:start; }
    .observations { grid-template-columns: repeat(2,minmax(0,1fr)); align-items: start; }
  }
  @media(max-width: 640px) {
    .instruments { grid-template-columns: repeat(2,minmax(0,1fr)); }
    .instruments > div:last-child { grid-column: 1/-1; border-top: 1px solid var(--line-soft); border-inline: 0; padding-inline-start: 0; }
  }
</style>
