<script lang="ts">
  import type { MetricDef, MetricKind, MetricValue } from '../../src/contracts/derived.ts'
  import { metricReadout } from '../lib/readout.ts'
  import Badge from './Badge.svelte'
  import Reason from './Reason.svelte'
  let { value, def, kind, unit, showSource = false }: {
    value: MetricValue | undefined; def?: MetricDef; kind?: MetricKind; unit?: string; showSource?: boolean
  } = $props()
  const item = $derived(metricReadout(value, def, kind, unit))
</script>
{#if item.unavailable}
  <Reason label={item.text} reason={item.reason} />
{:else}
  <span class="value">
    <data class="amount" value={String(value?.v)}>{item.text}{#if item.unit}<span class="unit">{'\u202f'}{item.unit}</span>{/if}</data>
    <Badge kind={item.kind} src={value?.src} />
    {#if item.band}<small class="band">Range {item.band}</small>{:else if item.bandNote}<small>{item.bandNote}</small>{/if}
  </span>
{/if}
{#if showSource && item.source}<small class="source">{item.source}</small>{/if}
<style>
  .value { display: inline-flex; align-items: baseline; flex-wrap: wrap; gap: .25em .55em; overflow-wrap: anywhere; }
  .amount { font-family: var(--mono); }
  .unit { font-size: .8em; color: var(--muted); white-space: nowrap; }
  small { color: var(--muted); font: .75rem/1.4 var(--sans); }
  .source { display: block; margin-top: .25rem; overflow-wrap: anywhere; }
</style>
