<script lang="ts">
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { PREFIX_LABEL, trendableGroups, trendView } from '#source/ui-core/lib/shape.ts'
  import Badge from '../../design/Badge.svelte'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import Segmented from '../../design/Segmented.svelte'
  import { trendHref, type ViewProps } from '../../routes.ts'
  import { dailyPoints, dayReading, displayUnit, rangeText, summaryDays, trendNumber, visibleDays } from './series.ts'
  import { dailyFitWindowDays, FIT_SCOPE_TEXT } from '../flow/study.ts'
  import { dailyPlot, distributionPlot } from './charts.ts'
  import { metricHref } from '../metrics/reference.ts'

  let { dataset, query }: ViewProps = $props()
  let window = $state('all')
  const windows = [{ value: '28', label: '28 days' }, { value: '90', label: '90 days' }, { value: 'all', label: 'All days' }]
  const groups = $derived(trendableGroups(dataset.registry.filter(d => d.scope !== 'lifetime' && !Object.hasOwn(Object.prototype, d.id))))
  const defs = $derived(groups.flatMap(g => g.metrics))
  const requested = $derived(defs.find(d => d.id === query.m))
  const def = $derived(requested ?? defs.find(d => d.id === M.urineVolume) ?? defs[0])
  const view = $derived(def && trendView(def))
  const unit = $derived(def ? displayUnit(def) : '')
  const points = $derived(def ? dailyPoints(dataset, def) : [])
  const visible = $derived(visibleDays(points, window))
  const available = $derived(visible.filter(d => d.value !== null))
  const kinds = $derived([...new Set(available.map(d => d.kind))])
  const seriesKind = $derived(kinds.length === 1 ? kinds[0] : view?.dailyMedian ? 'derived' : undefined)
  const latestWindow = $derived(visible.findLast(d => d.counts?.some(count => count > 0)))
  const summary = $derived(summaryDays(visible))
  const latest = $derived(summary.latest)
  const end = $derived(summary.end)
  // The baseline tile refers to the same day as the latest value (honesty F6).
  const reference = $derived(summary.reference)
  const fitWindow = $derived(def?.id === M.dayQmaxAt300 ? dailyFitWindowDays(dataset) : null)
  const ordinal = $derived(view?.ordinal === true)
  const types = [1, 2, 3, 4, 5, 6, 7]
  const headers = $derived([
    'Local day', view?.seriesLabel ?? 'Value',
    ...(ordinal ? ['Observed range, prior 28 days (derived)'] :
      ['Prior median ' + unit + ' (derived)', 'Personal band ' + unit + ' (derived)', 'Prior days with values (derived)']),
    'Late updates (derived)',
  ])
  const rows = $derived(visible.map(d => [
    d.day, dayReading(d, unit),
    ...(ordinal ? [rangeText(d, true)] : [
      d.median === null ? d.baselineReason ?? 'Median unavailable.' : trendNumber(d.median, unit, true),
      rangeText(d, false), d.windowDays ?? d.baselineReason ?? 'Window unavailable.',
    ]),
    d.lateUpdates ?? 'No update epoch',
  ]))
</script>

<div class="trends">
  <header class="page-head">
    <div><h1>Trends</h1><p>Explore daily observations against a personal rolling baseline.</p></div>
    {#if visible[0] && end}
      <div class="period"><span>Local date range <Badge kind="derived" /></span><time>{visible[0].day} / {end.day}</time></div>
    {/if}
  </header>

  {#if query.m !== undefined && !requested}
    <p role="status"><code>{query.m || '(empty metric ID)'}</code> {dataset.registry.some(d => d.id === query.m) ? 'is not trendable.' : 'is not in the registry.'}
      <a href={metricHref(query.m)}>View in Metrics</a>
    </p>
  {/if}

  {#if def && view}
    <div class="controls">
      <label for="trend-metric">Metric to chart
        <select id="trend-metric" value={def.id} onchange={e => location.hash = trendHref(e.currentTarget.value)}>
          {#each groups as group (group.prefix)}
            <optgroup label={Object.hasOwn(PREFIX_LABEL, group.prefix) ? PREFIX_LABEL[group.prefix] : group.prefix}>
              {#each group.metrics as m (m.id)}<option value={m.id}>{m.label}</option>{/each}
            </optgroup>
          {/each}
        </select>
      </label>
      <Segmented label="Visible range" options={windows} bind:value={window} />
    </div>
    {#if def.id === M.dayQmaxAt300}
      <p class="window-note" data-testid="fit-window">Each day's value is a fit over the trailing {fitWindow === null ? 'window' : fitWindow + ' days'}. Flow lab shows one fit over {FIT_SCOPE_TEXT}, so the two can differ.</p>
    {/if}

    {#if end}
      <dl class="readouts" aria-label="Trend summary">
        <div>
          <dt>Latest available {#if latest}<Badge kind={latest.kind} />{/if}</dt>
          {#if latest}<dd>{trendNumber(latest.value, unit, latest.dailyMedian)} <small>{unit}</small></dd><dd class="sub">{latest.day}</dd>
            {#if latest.src}<dd class="sub" data-testid="latest-src">{latest.src}</dd>{/if}
            {#if summary.withheld}<dd class="sub" data-testid="withheld-day">{summary.withheld.day}: {summary.withheld.reason ?? 'no value'}</dd>{/if}
          {:else}<dd class="sub">{end.reason ?? 'No daily observations.'}</dd>{/if}
        </div>
        <div>
          <dt>{ordinal ? 'Prior category range' : 'Prior rolling median'} <Badge kind="derived" /></dt>
          {#if reference && ordinal && reference.lo !== null && reference.hi !== null}
            <dd>{rangeText(reference, true)}</dd>
          {:else if reference && !ordinal && reference.median !== null}
            <dd>{trendNumber(reference.median, unit, true)} <small>{unit}</small></dd>
          {:else}
            <dd class="sub">{ordinal ? 'No types observed in the prior window.' : reference?.baselineReason}</dd>
          {/if}
          <dd class="sub">Before {reference?.day}</dd>
        </div>
        <div>
          <dt>Days with a value <Badge kind="derived" /></dt>
          <dd>{available.length} <small>of {visible.length}</small></dd>
          <dd class="sub">In the visible range</dd>
        </div>
      </dl>

      <div class="trend-chart">
        <ChartFrame title={view.title} kind={seriesKind} {rows} {headers}
          summary={ordinal
            ? 'Each dot is a daily median. Vertical strokes span the lowest to highest type observed in the preceding 28 days. A daily median can fall between categories.'
            : 'The dashed line is the median of the preceding 28 local days. The band spans two scaled median absolute deviations on either side. Each day has equal weight. A baseline needs at least seven days with values.'}
          build={frame => dailyPlot(frame, visible, view?.title ?? '', unit, ordinal)} />
        <ul class="legend" aria-label="Chart legend">
          {#each kinds as kind}
            <li><i class:daily={kinds.length === 1} class:square={kinds.length > 1 && kind === 'measured'}
              class:circle={kinds.length > 1 && kind === 'derived'} aria-hidden="true"></i>{view.seriesLabel} <Badge {kind} /></li>
          {/each}
          <li><i class="baseline" aria-hidden="true"></i>{ordinal ? 'Prior category range' : 'Rolling baseline'} <Badge kind="derived" /></li>
          {#if available.length !== visible.length}<li><b aria-hidden="true">×</b> Missing day</li>{/if}
          {#if visible.some(d => d.lateUpdates !== null)}<li><b aria-hidden="true">◇</b> Records updated late</li>{/if}
        </ul>
      </div>

      {#if ordinal}
        <div class="distribution"><ChartFrame title="Bristol category distribution" kind="derived"
          summary="Each column covers the 28 days before its date. Stronger colour means a larger share of the observed stools in that window. The table gives counts for every type."
          headers={['Local day', ...types.map(t => 'Type ' + t + ' (derived count)')]}
          rows={visible.map(d => [d.day, ...types.map((_, i) => d.counts?.[i] ?? 'No observations')])}
          build={frame => distributionPlot(frame, visible)} />
          {#if latestWindow?.counts}
            <section class="last-window" aria-label="Latest window counts by Bristol type">
              <h3>Observations in the 28 days before {latestWindow.day} <Badge kind="derived" /></h3>
              <dl>{#each latestWindow.counts as count, i}<div><dt>Type {i + 1}</dt><dd>{count}</dd></div>{/each}</dl>
            </section>
          {/if}
        </div>
      {/if}
    {:else}<EmptyState title="No daily observations" detail="This dataset has no local days for the selected metric." />{/if}
  {:else}<EmptyState title="No trendable metrics" detail="The registry contains no measured or derived numerical series to chart." />{/if}
</div>

<style>
  .trends { display: grid; min-width: 0; gap: clamp(1rem, 2vw, 1.8rem); }
  .page-head,.controls { display: flex; align-items: end; justify-content: space-between; flex-wrap: wrap; gap: 1rem; }
  .page-head p { margin-top: .45rem; color: var(--muted); font-size: .92rem; }
  .period { color: var(--muted); font-size: .75rem; }
  .period span { display: flex; align-items: center; gap: .5rem; }
  .period time { display: block; font: .76rem/1.7 var(--mono); color: var(--text); }
  .controls { border-block: 1px solid var(--line); padding: .85rem 0; }
  .controls > label { display: grid; gap: .3rem; color: var(--muted); font-size: .8rem; min-width: 0; max-width: 100%; }
  select { color: var(--text); width: clamp(15rem,33vw,28rem); max-width: 100%; font-size: .94rem; min-height: 2.15rem; }
  .readouts { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); margin: 0; }
  .readouts > div { padding-inline: clamp(.8rem,2.1vw,1.8rem); border-inline-start: 1px solid var(--line); }
  .readouts > div:first-child { padding-inline-start: 0; border: 0; }
  dt { font-size: .77rem; color: var(--muted); display: flex; flex-wrap: wrap; align-items: center; gap: .45rem; }
  dd { margin: .23rem 0 0; font: 500 clamp(1.2rem,2.4vw,2rem)/1.25 var(--mono); letter-spacing: -.06em; overflow-wrap: anywhere; }
  dd small { color: var(--muted); font: .77rem var(--mono); letter-spacing: 0; }
  .readouts dd:not(.sub) { display: flex; flex-wrap: wrap; align-items: baseline; gap: .15rem .4rem; }
  dd.sub { color: var(--muted); font: .75rem/1.5 var(--sans); letter-spacing: 0; }
  .trend-chart,.distribution { min-width: 0; container-type: inline-size; }
  .trend-chart :global(.plot) { min-height: 318px; }
  .distribution :global(.plot) { min-height: 201px; }
  @container (max-width: 480px) { .trend-chart :global(.plot) { min-height: 255px; } }
  .legend { display: flex; flex-wrap: wrap; align-items: center; column-gap: 1.25rem; row-gap: .4rem; margin: .7rem 0 0; padding: 0; list-style: none; }
  .legend li { display: flex; align-items: center; gap: .35rem; color: var(--muted); font-size: .75rem; }
  .legend i { display: inline-block; width: .95rem; }
  .daily { border-top: 2px solid var(--accent); }
  .window-note { color: var(--muted); font-size: .85rem; margin: 0; }
  .legend .square,.legend .circle { width: .55rem; height: .55rem; background: var(--measured); }
  .legend .circle { border-radius: 50%; background: var(--derived); }
  .last-window { padding: 1rem var(--space); border-bottom: 1px solid var(--line); }
  .last-window h3 { font-size: .86rem; font-weight: 500; }
  .last-window dl { margin: .6rem 0 0; display: grid; grid-template-columns: repeat(auto-fit,minmax(3.2rem,1fr)); gap: .5rem; }
  .last-window dd { font-size: 1rem; }
  .baseline { border-top: 2px dashed var(--derived); }
  @media(max-width: 620px) {
    .readouts { gap: .65rem; }
    .readouts > div { padding: 0; border: 0; }
    .readouts dt { display: grid; gap: .25rem; align-content: start; }
    .readouts dd { margin-top: .45rem; }
  }
</style>
