<script lang="ts">
  import type { MetricKind } from '../../../src/contracts/derived.ts'
  import { registryIndex } from '#source/ui-core/lib/shape.ts'
  import Badge from '../../design/Badge.svelte'
  import Button from '../../design/Button.svelte'
  import EmptyState from '../../design/EmptyState.svelte'
  import Icon from '../../design/Icon.svelte'
  import type { ViewProps } from '../../routes.ts'
  import Definition from './Definition.svelte'
  import { kinds, metricHref, provenance, unitLabel, visibleDefinitions } from './reference.ts'

  let { dataset, query }: ViewProps = $props()
  let search = $state('')
  let scope = $state('')
  let kind = $state<MetricKind | null>(null)
  const defs = $derived(registryIndex(dataset.registry))
  const requested = $derived(query.m)
  const detail = $derived(requested === undefined ? undefined : defs.get(requested))
  const scopes = $derived([...new Set(dataset.registry.map(d => d.scope))])
  const rows = $derived(visibleDefinitions(dataset.registry, search, scope, kind))
  const filtered = $derived(Boolean(search || scope || kind))

  function reset() {
    search = ''
    scope = ''
    kind = null
  }
</script>

{#if requested !== undefined}
  <div class="definition-page">
    <a class="back" href="#/metrics"><span aria-hidden="true">←</span> All metrics</a>
    {#if detail}
      <Definition def={detail} {dataset} {defs} />
    {:else}
      <h1>Metric unavailable</h1>
      <p>The registry in this dataset has no definition for <code>{requested}</code>.</p>
    {/if}
  </div>
{:else}
  <div class="reference">
    <header>
      <h1>Metrics</h1>
      <p class="intro">Trace each metric to its inputs and reporting rules. The registry gives its usual provenance. Individual values carry the provenance of the source actually used.</p>
    </header>

    {#if dataset.registry.length}
      <fieldset>
        <legend>Filter by provenance</legend>
        <div class="kinds">
          {#each kinds as k}
            <button class="kind" type="button" aria-label={k} aria-pressed={kind === k}
              onclick={() => kind = kind === k ? null : k}>
              <Badge kind={k} /><span class="meaning">{provenance[k]}</span>
            </button>
          {/each}
        </div>
      </fieldset>
      <section class="registry" aria-label="Metric registry">
        <div class="filters">
          <label class="search">Search registry
            <input type="search" bind:value={search} placeholder="Metric, unit, formula, guard or citation" />
          </label>
          <label>Scope
            <select aria-label="Scope" bind:value={scope}><option value="">All scopes</option>
              {#each scopes as s}<option value={s}>{s}</option>{/each}
            </select>
          </label>
          <Button disabled={!filtered} onclick={reset}>Reset filters</Button>
        </div>
        <p class="count" role="status">{rows.length} of {dataset.registry.length} metrics <Badge kind="derived" /></p>
        {#if rows.length}
          <div class="columns labels" aria-hidden="true"><span>Metric</span><span>Scope</span><span>Unit</span><span>Provenance</span></div>
          <ul class="entries">
            {#each rows as d (d.id)}
              <li data-metric-id={d.id}>
                <a class="columns entry" href={metricHref(d.id)}>
                  <span class="identity"><strong>{d.label || d.id}</strong><code>{d.id}</code></span>
                  <span class="scope">{d.scope}</span><span class="unit">{unitLabel(d.unit)}</span>
                  <span class="kind-cell"><Badge kind={d.kind} /></span>
                  <span class="go"><Icon name="chevron" size={15} /></span>
                </a>
              </li>
            {/each}
          </ul>
        {:else}
          <EmptyState title="No matching metrics" detail="Change the search text or reset the scope and provenance filters." />
        {/if}
      </section>
    {:else}
      <EmptyState title="No metric definitions" detail="The local dataset contains an empty registry." />
    {/if}
  </div>
{/if}

<style>
  .reference,.definition-page { display: grid; min-width: 0; gap: clamp(1.15rem,2vw,2rem); }
  .intro { color: var(--muted); max-width: 66ch; margin-top: .55rem; }
  .back { justify-self: start; display: inline-flex; gap: .5rem; align-items: center; font-size: .88rem; }
  .definition-page { overflow-wrap: anywhere; }
  fieldset { min-width: 0; border: 0; margin: 0; padding: 0; }
  legend,.filters label,.labels { font-size: .76rem; font-weight: 600; color: var(--muted); }
  legend { padding: 0; margin-bottom: .45rem; }
  .kinds { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: .6rem; }
  .kind { display: grid; gap: .5rem; align-content: start; padding: .9rem 1rem; text-align: start; border-radius: var(--radius); }
  .kind :global(.badge) { font-size: .83rem; }
  .meaning { color: var(--muted); font-size: .8rem; }
  .registry { min-width: 0; }
  .filters { display: flex; flex-wrap: wrap; gap: .65rem 1rem; align-items: end; }
  .filters label { display: grid; gap: .25rem; min-width: 0; }
  .filters .search { flex: 1 1 18rem; }
  input,select { min-width: 0; min-height: 2.6rem; color: var(--text); border: 1px solid var(--line); border-radius: 5px; background: var(--surface); padding: .45rem .75rem; font: 400 .9rem var(--sans); }
  input::placeholder { color: var(--muted); }
  .filters :global(button) { min-height: 2.6rem; font-size: .85rem; }
  .count { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; margin: 1rem 0 .55rem; font: .75rem var(--mono); color: var(--muted); }
  .columns { display: grid; grid-template-columns: minmax(10rem,2.7fr) minmax(4rem,.7fr) minmax(4.5rem,.9fr) minmax(5rem,.85fr) 1rem; align-items: center; gap: .7rem; padding: .75rem 1rem; }
  .labels { background: var(--raised); border-radius: 5px 5px 0 0; }
  .entries { list-style: none; margin: 0; padding: 0; }
  .entry { border-bottom: 1px solid var(--line-soft); text-decoration: none; color: var(--text); overflow-wrap: anywhere; }
  .entry:hover,.entry:focus-visible { background: var(--surface); }
  .identity { display: grid; gap: .15rem; }
  .identity strong { font-weight: 550; font-size: .92rem; }
  .identity code,.scope,.unit { color: var(--muted); font: .75rem/1.45 var(--mono); }
  .go { color: var(--accent); }
  @media(max-width: 900px) {
    .columns { grid-template-columns: minmax(8rem,2fr) minmax(3.7rem,.65fr) minmax(3.5rem,.65fr) minmax(4.6rem,.75fr) 1rem; }
  }
  @media(max-width: 640px) {
    .kinds { grid-template-columns: 1fr; gap: .35rem; }
    .kind { grid-template-columns: 5.25rem minmax(0,1fr); padding: .62rem .7rem; align-items: center; }
    .filters { gap: .55rem; }
    .filters .search { flex-basis: 100%; }
    .filters label { flex: 1; }
    .labels { display: none; }
    .entries { border-top: 1px solid var(--line); }
    .entry { display: flex; flex-wrap: wrap; gap: .3rem .8rem; padding: .75rem .15rem; position: relative; }
    .identity { flex-basis: 100%; padding-inline-end: 1.6rem; }
    .kind-cell { display: inline-flex; }
    .go { position: absolute; inset: .85rem .25rem auto auto; }
  }
</style>
