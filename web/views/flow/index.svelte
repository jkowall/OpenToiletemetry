<script lang="ts">
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { MIN_VALID_VOID_ML, MIN_VOIDS_FOR_FIT } from '../../../src/contracts/models.ts'
  import { MULTIPLES_SIZE } from '#source/ui-core/lib/flowcurve.ts'
  import { fmtNumber, fmtPercent } from '#source/ui-core/lib/format.ts'
  import Badge from '../../design/Badge.svelte'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import DataTable from '../../design/DataTable.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import Reason from '../../design/Reason.svelte'
  import Segmented from '../../design/Segmented.svelte'
  import Value from '../../design/Value.svelte'
  import { sessionCell } from '../../lib/table.ts'
  import { NO_FLOW_WITH_STOOL } from '../../lib/coverage.ts'
  import Reconstruction from './Reconstruction.svelte'
  import { recentPlot, scatterPlot, shapePlot, voidHref, voidStamp } from './charts.ts'
  import { dailyWindowNote, flowStudy, referenceHeading, referenceIntervalText } from './study.ts'
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { trendHref } from '#source/ui-core/lib/route.ts'

  let { dataset, query }: { dataset: DerivedDataset; query: Record<string, string> } = $props()
  const study = $derived(flowStudy(dataset))
  let field = $state('peak')
  const inputs = $derived(study.points.map(p => [p.key, p.v, p.q, p.avg!, p.eligible ? 'Eligible' : 'Below cutoff', sessionCell(p.sessionId)]))
  const fitted = $derived(study.curve.map((p, i) => [fmtNumber(p.v, 2), p.q === null ? 'Nonpositive fitted response' : fmtNumber(p.q, 3),
    p.q === null ? 'Nonpositive fitted response' : fmtNumber(study.band[i]?.lo, 3), p.q === null ? 'Nonpositive fitted response' : fmtNumber(study.band[i]?.hi, 3)]))
  const bins = $derived(study.bins.map(b => [b.x0.toFixed(2), b.x1.toFixed(2), b.count]))
  const recent = $derived(study.voids.slice(0, MULTIPLES_SIZE))
  const recentRows = $derived(recent.map(v => [
    { href: voidHref(v), label: voidStamp(v) }, v.volumeMl, v.qAvgMlS, v.qMaxMlS, sessionCell(v.sessionId),
  ]))
</script>

<div class="lab">
  <header class="top"><h1>Flow lab</h1>
    <p>Explore how peak and average flow change with voided volume.</p>
  </header>
  <section class="study" aria-label="Flow measurements and personal fit">
    <div class="observed">
      <Segmented label="Flow channel" options={[{ value: 'peak', label: 'Peak flow' }, { value: 'average', label: 'Average flow' }]} bind:value={field} />
      {#if inputs.length}
        <ChartFrame title={field === 'peak' ? 'Peak flow against volume' : 'Average flow against volume'} kind="measured"
          summary={field === 'peak' && study.fit
            ? 'Dots are fit-eligible voids. Crosses fall below the volume cutoff. The solid line is the derived personal fit and the shaded band is the spread of individual voids. Select a mark to open its session.'
            : 'Dots meet the personal fit volume cutoff. Crosses fall below it. Select a mark to open its session.'}
          headers={['Void key', 'Volume (mL, measured)', 'Peak (mL/s, measured)', 'Average (mL/s, measured)', 'Eligibility (derived)', 'Session']}
          rows={inputs} caption="Individual void measurements"
          build={ctx => scatterPlot(ctx, study, field)} />
      {:else}
        <EmptyState title="No plottable voids" detail="The scatterplot needs a recorded volume and a usable pair of flow measurements." />
      {/if}
    </div>
    <aside aria-label="Personal fit">
      <h2>Personal fit</h2>
      <div class="reference">
        <h3>{referenceHeading(study.fit?.n)}</h3>
        <Value value={study.reference} kind="derived" unit="mL/s" />
        {#if typeof study.reference.v === 'number'}
          <p>{referenceIntervalText(study.reference)}</p>
        {/if}
        <p class="window">{dailyWindowNote(dataset)} <a href={trendHref(M.dayQmaxAt300)}>Daily trend</a></p>
      </div>
      <dl class="coverage">
        <div><dt>Flow coverage</dt><dd>{#if study.total}{fmtPercent(study.usable / study.total, 1)} <Badge kind="derived" />
          <small>{fmtNumber(study.usable, 0)} of {fmtNumber(study.total, 0)} voids have usable flow.</small>
          {:else}<Reason reason="No voids recorded." />{/if}</dd></div>
        {#if study.withStool}
          <div data-testid="flow-coverage-without-stool"><dt>Flow coverage, sessions without stool (average and peak pair)</dt><dd>{#if study.withoutStool.total}{fmtPercent(study.withoutStool.usable / study.withoutStool.total, 1)} <Badge kind="derived" />
            <small>{fmtNumber(study.withoutStool.usable, 0)} of {fmtNumber(study.withoutStool.total, 0)} voids have an average and peak flow pair (the fit needs both); {fmtNumber(study.withoutStool.avgUsable, 0)} have a usable average flow.</small>
            {:else}<Reason reason="No voids in sessions without stool." />{/if}
            <small>{NO_FLOW_WITH_STOOL} {fmtNumber(study.withStool, 0)} {study.withStool === 1 ? 'void is' : 'voids are'} in such sessions.</small></dd></div>
        {/if}
        <div><dt>Plotted voids</dt><dd>{fmtNumber(inputs.length, 0)} <Badge kind="derived" /></dd></div>
        <div><dt>Fit-eligible voids</dt><dd>{fmtNumber(study.eligible, 0)} <Badge kind="derived" /></dd></div>
      </dl>
      <details class="method"><summary>Fit method and guards</summary>
        <p>Adapted from Bray et al. The least-squares fit uses a free intercept and measured voids only, without an added observation at the origin.</p>
        <code>√Qpeak = b₀ + b₁ × √V</code>
        <p>At least {MIN_VOIDS_FOR_FIT} voids of {MIN_VALID_VOID_ML} mL or more must have finite, usable flow and enough volume spread to resolve a slope. The fit stops at the observed volume limits. A nonpositive fitted response leaves a gap.</p>
        {#if study.fit}
          <dl class="coefficients"><div><dt>Volume limits</dt><dd>{fmtNumber(study.fit.volumeRange[0], 2)} to {fmtNumber(study.fit.volumeRange[1], 2)} mL <Badge kind="derived" /></dd></div>
            <div><dt>Intercept</dt><dd>{fmtNumber(study.fit.b0, 4)} <Badge kind="derived" /></dd></div>
            <div><dt>Slope</dt><dd>{fmtNumber(study.fit.b1, 4)} <Badge kind="derived" /></dd></div>
            <div><dt>Residual SD, square-root scale</dt><dd>{fmtNumber(study.fit.residualSd, 4)} <Badge kind="derived" /></dd></div></dl>
          <p>The scatterplot band extends 1.96 residual standard deviations on each side of the fitted line on the square-root scale.</p>
          <details><summary>Fitted curve data</summary>
            <DataTable caption="Personal fit and residual spread" headers={['Volume (mL, fit grid)', 'Fitted peak (mL/s, square-root fit squared, near the median; derived)', 'Spread low (mL/s, derived)', 'Spread high (mL/s, derived)']} rows={fitted} />
          </details>
        {/if}
      </details>
    </aside>
  </section>

  <Reconstruction voids={study.voids} param={query.void} />

  <div class="distributions" style:--recent-height={92 + recent.length * 23 + 'px'}>
    {#if study.shapeCount}
      <ChartFrame title="Shape factor" caption="Distribution of observed flow ratios" kind="derived" headers={['Ratio from (derived)', 'Ratio to (derived)', 'Voids (derived)']} rows={bins}
        summary="The ratio of average to peak flow describes the shape of a recorded void. A larger ratio means its average flow was closer to its peak."
        build={ctx => shapePlot(ctx, study.bins)} />
    {:else}
      <EmptyState title="Shape factor" detail="No observed shape factors are available for voids with usable flow." />
    {/if}
    {#if recent.length}
      <ChartFrame title="Recent flow measurements" caption="Recent measured average and peak flow pairs" kind="measured" rows={recentRows} headers={['Local time and void', 'Volume (mL, measured)', 'Average (mL/s, measured)', 'Peak (mL/s, measured)', 'Session']}
        summary="A circle marks measured average flow and a diamond marks measured peak flow. Select a mark to open that void’s reconstruction."
        build={ctx => recentPlot(ctx, recent)} />
    {/if}
  </div>
</div>

<style>
  .lab,.observed { display: grid; min-width: 0; }
  .lab { gap: clamp(1.25rem,2.3vw,2rem); }
  .top p { margin-top: .65rem; color: var(--muted); }
  .study,.distributions { display: grid; gap: 1rem; align-items: start; }
  .study { grid-template-columns: minmax(0, 2.1fr) minmax(13.5rem, .9fr); }
  .observed { gap: .75rem; }
  .observed :global(.plot) { min-height: 305px; }
  aside { min-width: 0; align-self: stretch; padding: var(--space); border-block: 1px solid var(--line); }
  aside h2 { font-size: 1.13rem; }
  .reference { padding: 1.15rem 0; }
  .reference h3,dt { color: var(--muted); font-size: .79rem; font-weight: 500; }
  .reference :global(.amount) { font-size: clamp(1.55rem,2.45vw,2.5rem); }
  .reference p,dd small,.method p { font-size: .79rem; color: var(--muted); line-height: 1.55; }
  .reference p { margin-top: .35rem; }
  dl,dd { margin: 0; }
  .coverage > div,.coefficients > div { border-top: 1px solid var(--line-soft); padding: .52rem 0; }
  dd { font-family: var(--mono); overflow-wrap: anywhere; }
  dd small { display: block; font-family: var(--sans); }
  .method { border-top: 1px solid var(--line-soft); padding-top: .35rem; }
  .method summary { font-size: .8rem; color: var(--accent); }
  .method p,.method code,.coefficients { margin-top: .65rem; }
  .method code { display: block; padding: .45rem .6rem; background: var(--raised); font-size: .85rem; }
  .distributions { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .distributions > :global(section:first-child > .plot) { min-height: 210px; }
  .distributions > :global(section:nth-child(2) > .plot) { min-height: var(--recent-height); }
  @media(max-width: 980px) {
    .study,.distributions { grid-template-columns: minmax(0,1fr); }
    .coverage,.coefficients { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,10rem),1fr)); gap: 0 1rem; }
  }
</style>
