<script lang="ts">
  import type { DerivedDataset, MetricDef } from '../../../src/contracts/derived.ts'
  import { contextUnitText, correlationReadout, MIN_PAIRED_DAYS } from '#source/ui-core/lib/context.ts'
  import { fmtNumber } from '#source/ui-core/lib/format.ts'
  import Badge from '../../design/Badge.svelte'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import { compareDays, signalText, toiletUnit, type SignalRow, type SourceSeries } from './series.ts'
  import { signalPlot, pairedPlot } from './plots.ts'

  let { dataset, toilet, context }: { dataset: DerivedDataset; toilet: MetricDef; context: SourceSeries } = $props()
  const data = $derived(compareDays(dataset, toilet, context))
  const paired = $derived(data.rows.filter(r => r.toilet !== null && r.context !== null && r.coverageOk))
  const kinds = $derived([...new Set(data.rows.flatMap(r => r.toiletKind ?? []))])
  const rank = $derived(correlationReadout(data.pairs))
  const xUnit = $derived(contextUnitText(context.unit)), yUnit = $derived(toiletUnit(toilet))
  const contextTitle = $derived((context.mode === 'sum' ? 'Daily total' : 'Daily mean') + ' · ' + context.label)
  function reading(row: SignalRow, field: 'toilet' | 'context') {
    return signalText(row, field, toilet, context)
  }
  const headers = $derived(['Local day (derived)', toilet.label, contextTitle, 'Pairing'])
  const table = $derived(data.rows.map(r => [r.day, reading(r, 'toilet'), reading(r, 'context'),
    r.toilet === null || r.context === null ? 'Missing value' : r.coverageOk ? 'Included' : 'Insufficient coverage']))
</script>

{#if !data.rows.length}
  <EmptyState title="No local days to compare" detail="The dataset has no usable daily summaries." />
{:else}
  <div class="series">
    <ChartFrame title={toilet.label} kind={kinds.length === 1 ? kinds[0] : undefined}
      summary={kinds.length > 1 ? 'Provenance varies by day. Read the point or table cell for its label. Crosses mark days below the coverage threshold.'
        : 'Crosses mark days below the coverage threshold. Gaps retain their reasons in the table.'}
      {headers} rows={table} caption="Aligned daily readings"
      build={size => signalPlot(size, data.rows, 'toilet', yUnit, row => row.day + '\n' + reading(row, 'toilet'))} />
    <ChartFrame title={contextTitle} kind="derived"
      summary={context.source + ' supplied ' + fmtNumber(context.pointCount, 0) + ' source readings. ' +
        (context.mode === 'sum' ? 'Durations, counts and amounts are summed by local day.' : 'Levels are averaged by local day.')}
      {headers} rows={table} caption="Aligned daily readings"
      build={size => signalPlot(size, data.rows, 'context', xUnit, row => row.day + '\n' + reading(row, 'context'))} />
  </div>
  <section class="pairing" aria-label="Paired-day comparison">
    <div class="pair-info">
      <h2>Paired days</h2>
      <p class="caption">Days with both readings and sufficient toilet coverage</p>
      <div class="count">{fmtNumber(rank.n, 0)} <Badge kind="derived" /></div>
      <p class="sub"><strong>{fmtNumber(data.excludedCoverage, 0)}</strong> excluded for coverage <Badge kind="derived" /></p>
      <div class="rank"><p class="readout" aria-live="polite">{rank.text} <Badge kind="derived" /></p>
        {#if rank.n < MIN_PAIRED_DAYS}
          <p class="sub">A coefficient on so few days would mostly reflect chance, so none is calculated.</p>
        {/if}
      </div>
    </div>
    {#if paired.length}
      <ChartFrame title="Daily pairs" summary={'Horizontal: ' + contextTitle + '. Vertical: ' + toilet.label + '. Each point is one local day.'}
        headers={headers.slice(0,3)} rows={paired.map(r => [r.day, reading(r, 'toilet'), reading(r, 'context')])}
        build={size => pairedPlot(size, paired, xUnit, yUnit, r => r.day + '\n' + context.label + ' ' + reading(r, 'context') + '\n' + toilet.label + ' ' + reading(r, 'toilet'))} />
    {:else}
      <EmptyState title="No paired readings" detail="A pair requires both series on the same local day and sufficient toilet coverage." />
    {/if}
  </section>
{/if}

<style>
  .series { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 1rem; align-items: start; }
  .pairing { display: grid; grid-template-columns: minmax(0,.85fr) minmax(0,1.15fr); gap: var(--space); align-items: start; }
  .pair-info { min-width: 0; border-top: 2px solid var(--line); padding-top: 1rem; }
  .caption,.sub { margin-top: .4rem; font-size: .86rem; color: var(--muted); }
  .count { display: flex; align-items: baseline; gap: .7rem; font: 500 clamp(2.45rem,4vw,4rem)/1.2 var(--mono); letter-spacing: -.065em; margin-top: .5rem; }
  .sub strong { font: .9rem var(--mono); color: var(--text); }
  .rank { margin-top: 1.05rem; border-top: 1px solid var(--line-soft); padding-top: 1rem; }
  .readout { max-width: 48ch; color: var(--muted); font-size: .9rem; line-height: 1.65; }
  @media (max-width: 1050px) { .series,.pairing { grid-template-columns: minmax(0,1fr); } }
</style>
