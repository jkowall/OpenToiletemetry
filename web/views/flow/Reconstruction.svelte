<script lang="ts">
  import type { MetricValue } from '../../../src/contracts/derived.ts'
  import { FLOW_PEAK_POSITION } from '../../../src/contracts/models.ts'
  import { flowModel, pickVoid, voidParam, type FlowVoid } from '#source/ui-core/lib/flowcurve.ts'
  import { fmtNumber, fmtPercent } from '#source/ui-core/lib/format.ts'
  import { sessionHref } from '#source/ui-core/lib/route.ts'
  import Badge from '../../design/Badge.svelte'
  import ChartFrame from '../../design/ChartFrame.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import Value from '../../design/Value.svelte'
  import { curvePlot, voidStamp } from './charts.ts'

  let { voids, param }: { voids: (FlowVoid & { activeTime: MetricValue })[]; param?: string } = $props()
  let picker: HTMLSelectElement | undefined = $state()
  const selected = $derived(pickVoid(voids, param))
  const activeTime = $derived(voids.find(v => v === selected)?.activeTime)
  const model = $derived(selected && flowModel(selected))
  const rows = $derived(model?.rows.map(r => [r.t, r.q, r.lo, r.hi].map(v => fmtNumber(v, 4))) ?? [])
  // The application shell focuses main on every hash change. Keep a void deep
  // link or a picker change at the reconstruction once that navigation settles.
  $effect(() => {
    const select = picker
    if (!select || !selected || param !== voidParam(selected)) return
    const frame = requestAnimationFrame(() => {
      select.focus({ preventScroll: true })
      select.scrollIntoView({ block: 'start' })
    })
    return () => cancelAnimationFrame(frame)
  })
  function pick(event: Event) {
    location.hash = '#/flow?void=' + encodeURIComponent((event.currentTarget as HTMLSelectElement).value)
  }
</script>

<section class="explorer" aria-labelledby="explorer-heading">
  <div class="explorer-head">
    <div><h2 id="explorer-heading">Reconstructed flow curves</h2>
      <p>The device supplies a volume and two flow rates. The replay reconstructs the shape between them.</p>
    </div>
    {#if selected}
      <label><span>Void to reconstruct</span>
        <select bind:this={picker} value={voidParam(selected)} onchange={pick}>
          {#each voids as v}<option value={voidParam(v)}>{voidStamp(v)}</option>{/each}
        </select>
      </label>
    {/if}
  </div>
  {#if selected && model}
    <div class="model">
      <ChartFrame title="Flow curve for one void" kind="modeled" build={ctx => model && curvePlot(ctx, model)}
        headers={['Time (s, modeled grid)', 'Flow (mL/s, modeled)', 'Envelope low (mL/s, modeled)', 'Envelope high (mL/s, modeled)']}
        {rows} caption="All reconstructed flow samples and their peak-position envelope"
        summary={`The shaded envelope moves the modeled peak from ${fmtPercent(FLOW_PEAK_POSITION.lo)} to ${fmtPercent(FLOW_PEAK_POSITION.hi)} of flow time. The central curve places it at ${fmtPercent(FLOW_PEAK_POSITION.mid)}. Sample times are fixed by volume and average flow. The area under the curve equals the measured volume.`} />
      <aside aria-label="Reconstruction inputs">
        <header><h3>Source void</h3><a href={sessionHref(selected.sessionId)}>Open session ↗</a></header>
        <dl>
          <div><dt>Volume</dt><dd><Value value={{ v: selected.volumeMl }} kind="measured" unit="mL" /></dd></div>
          <div><dt><i class="key peak"></i>Measured peak flow</dt><dd><Value value={{ v: selected.qMaxMlS }} kind="measured" unit="mL/s" /></dd></div>
          <div><dt><i class="key avg"></i>Measured average flow</dt><dd><Value value={{ v: selected.qAvgMlS }} kind="measured" unit="mL/s" /></dd></div>
          <div><dt>Flow time <small>volume / average</small></dt><dd><Value value={{ v: model.durationS }} kind="derived" unit="s" /></dd></div>
          <div><dt>Reported active time</dt><dd><Value value={activeTime} kind="measured" unit="s" /></dd></div>
        </dl>
      </aside>
    </div>
    {#if model.shapeClamped}
      <p class="clamp"><Badge kind="modeled" /> The replay clamps this average-to-peak ratio. Its drawn peak is {fmtNumber(model.curvePeakMlS, 2)} mL/s, {model.peakOffset} than the measured peak. The plotted envelope gives the range at each sample.</p>
    {/if}
  {:else}
    <EmptyState title="No reconstructable curve" detail="A reconstruction needs a positive measured volume, average flow and peak flow for the same void." />
  {/if}
</section>

<style>
  .explorer { display: grid; gap: 1rem; border-top: 1px solid var(--line); padding-top: var(--space); min-width: 0; }
  .explorer-head, aside header { display: flex; justify-content: space-between; gap: 1rem; align-items: end; flex-wrap: wrap; }
  .explorer-head p,.clamp { font-size: .87rem; color: var(--muted); max-width: 65ch; margin-top: .45rem; }
  label { min-width: 0; max-width: 100%; }
  label span { display: block; margin-bottom: .3rem; color: var(--muted); font-size: .77rem; }
  select { max-width: 100%; font: .8rem/1.45 var(--mono); }
  .model { display: grid; grid-template-columns: minmax(0, 2.1fr) minmax(13.5rem, .9fr); gap: 1rem; }
  .model :global(.plot) { min-height: 295px; }
  aside { padding: var(--space); min-width: 0; border-block: 1px solid var(--line); }
  aside header { align-items: baseline; margin-bottom: .6rem; }
  aside a,dt { font-size: .79rem; }
  dl,dd { margin: 0; }
  dl > div { padding: .55rem 0; border-top: 1px solid var(--line-soft); }
  dt { color: var(--muted); } dt small { margin-left: .25rem; }
  dd { margin-top: .18rem; }
  .key { display: inline-block; vertical-align: middle; width: 1.4rem; height: 0; margin-right: .35rem; border-top: 2px dashed var(--measured); }
  .key.avg { border-top-style: dotted; }
  .clamp { margin: 0; max-width: 90ch; }
  @media(max-width: 980px) {
    .model { grid-template-columns: minmax(0,1fr); }
    aside dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%,9rem),1fr)); gap: .5rem 1rem; }
  }
</style>
