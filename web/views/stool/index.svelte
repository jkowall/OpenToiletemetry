<script lang="ts">
  import type { DerivedDataset } from '../../../src/contracts/derived.ts'
  import { M } from '../../../src/contracts/metric-ids.ts'
  import { trendHref } from '#source/ui-core/lib/route.ts'
  import { registryIndex } from '#source/ui-core/lib/shape.ts'
  import { effectiveKind } from '#source/ui-core/lib/format.ts'
  import Badge from '../../design/Badge.svelte'
  import Tabs from '../../design/Tabs.svelte'
  import Value from '../../design/Value.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import { ledgerData } from './ledger.ts'
  import Bristol from './Bristol.svelte'
  import Timing from './Timing.svelte'
  import Estimates from './Estimates.svelte'

  let { dataset }: { dataset: DerivedDataset } = $props()
  let tab = $state('bristol')
  const ledger = $derived(ledgerData(dataset))
  const defs = $derived(registryIndex(dataset.registry))
  const classified = $derived(ledger.records.filter(r => r.type.v !== null).length)
  const latest = $derived(dataset.days.at(-1))
  const regularity = $derived(latest?.metrics[M.rollingIntervalCv])
  const observed = $derived(effectiveKind(defs.get(M.rollingIntervalCv), regularity) !== 'modeled')
</script>
<div class="ledger">
  <header><h1>Stool ledger</h1><p>Recorded categories, timing and paper use across stool sessions.</p></header>
  {#if ledger.records.length || dataset.days.length}
    <dl class="readouts">
      <div><dt>Recorded stool sessions</dt><dd>{ledger.records.length} <Badge kind="derived" /></dd></div>
      <div><dt>With a Bristol type</dt><dd>{classified} <Badge kind="derived" /></dd></div>
      <div><dt>Timing regularity (CV)</dt><dd><Value value={observed ? regularity : { v: null, reason: 'No observed regularity value.' }} kind="derived" /></dd>
        {#if latest}<small>Trailing 28 days ending {latest.day}. <a href={trendHref(M.rollingIntervalCv)}>View trend</a></small>{/if}
      </div>
    </dl>
    <Tabs label="Stool analysis" options={[{value:'bristol',label:'Bristol types'}, {value:'timing',label:'Timing and paper'}, {value:'classes',label:'Classes and estimates'}]} bind:value={tab}>
      {#snippet children(active)}
        {#if active === 'bristol'}
          {#if ledger.weeks.length}<Bristol {ledger} />{:else}<EmptyState title="No dated observations" detail="The dataset contains no usable local day summaries." />{/if}
        {:else if active === 'timing'}<Timing {ledger} />
        {:else}<Estimates {ledger} {dataset} />{/if}
      {/snippet}
    </Tabs>
  {:else}<EmptyState title="No stool observations" detail="No stool sessions or local day summaries are present in this recording." />{/if}
</div>
<style>
  .ledger { min-width: 0; }
  header p { color: var(--muted); margin-top: .45rem; font-size: .9rem; }
  header { margin-bottom: clamp(1.1rem,2vw,2rem); }
  .readouts { margin: 0 0 1.2rem; display: grid; grid-template-columns: 1fr 1fr 1.35fr; border-block: 1px solid var(--line); }
  .readouts div { padding: 1rem 1rem 1rem 0; min-width: 0; }
  dt,small { font-size: .8rem; color: var(--muted); }
  dd { display: flex; flex-wrap: wrap; align-items: baseline; gap: .3rem .6rem; margin: .22rem 0; font: clamp(1.35rem,2.4vw,2.2rem)/1.2 var(--mono); letter-spacing: -.04em; }
  dd :global(.missing) { font: .86rem/1.4 var(--sans); letter-spacing: normal; }
  small { display: block; margin-top: .25rem; }
  @media(max-width: 650px) { .readouts { grid-template-columns: 1fr 1fr; } .readouts div { padding: .7rem .5rem .7rem 0; } .readouts div:last-child { grid-column: span 2; border-top: 1px solid var(--line-soft); } }
</style>
