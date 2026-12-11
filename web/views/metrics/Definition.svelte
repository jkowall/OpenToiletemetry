<script lang="ts">
  import type { DerivedDataset, MetricDef } from '../../../src/contracts/derived.ts'
  import { plainFormula, safeHref } from '#source/ui-core/lib/format.ts'
  import { trendView } from '#source/ui-core/lib/shape.ts'
  import Badge from '../../design/Badge.svelte'
  import Value from '../../design/Value.svelte'
  import Panel from '../../design/Panel.svelte'
  import { canTrend, locationFor, metricHref, unitLabel } from './reference.ts'

  let { def, dataset, defs }: { def: MetricDef; dataset: DerivedDataset; defs: Map<string, MetricDef> } = $props()
  const citation = $derived(safeHref(def.citation?.url))
  const series = $derived(canTrend(def) ? trendView(def) : null)
  const where = $derived(locationFor(def, dataset))
</script>

<header>
  <p class="identifier">{def.id}</p>
  <h1>{def.label || def.id}</h1>
  <p class="description">{def.description || 'The registry supplies no description.'}</p>
  <dl class="metadata">
    <div><dt>Registry provenance</dt><dd><Badge kind={def.kind} /></dd></div>
    <div><dt>Scope</dt><dd>{def.scope}</dd></div>
    <div><dt>Unit</dt><dd>{unitLabel(def.unit)}{#if unitLabel(def.unit) !== def.unit} <small>({def.unit})</small>{/if}</dd></div>
    <div><dt>Value type</dt><dd>{def.valueType}</dd></div>
  </dl>
</header>

<div class="detail-grid">
  <Panel title="How it is produced">
    <dl class="fields">
      <div><dt>Formula</dt><dd><code class="formula">{plainFormula(def.formula) || 'No formula supplied.'}</code></dd></div>
      <div><dt>Input fields</dt><dd>
        {#if def.inputs.length}
          <ul class="inputs">
            {#each def.inputs as input}
              <li>{#if input !== def.id && defs.has(input)}
                <a href={metricHref(input)}><code>{input}</code></a>
              {:else}<code>{input}</code>{/if}</li>
            {/each}
          </ul>
        {:else}No input fields supplied.{/if}
      </dd></div>
      <div><dt>Guard</dt><dd>{plainFormula(def.guard) || 'No guard supplied.'}</dd></div>
      <div><dt>Citation</dt><dd>
        {#if citation}<a href={citation} target="_blank" rel="noopener noreferrer">{def.citation?.text || citation}</a>
        {:else}{def.citation?.text || 'No citation supplied in this registry entry.'}{/if}
      </dd></div>
    </dl>
  </Panel>
  <div class="side">
    <Panel title="Where it appears">
      {#if where.path}<p class="label">Field in derived.json</p><code class="path">{where.path}</code>
      {:else}<p>The registry supplies no recognized storage scope for this field.</p>{/if}
      {#if where.value}
        <p class="label sample">{def.scope === 'lifetime' ? 'Lifetime value' : 'Value in the example session'}</p>
        <Value {def} value={where.value} showSource />
      {/if}
      {#if where.note}<p class="explanation">{where.note}</p>{/if}
      {#each where.links as link}<a class="jump" href={link.href}>{link.label} <span aria-hidden="true">→</span></a>{/each}
    </Panel>
    <Panel title="Trend policy">
      {#if series}
        <div class="series"><strong>{series.title}</strong> <Badge kind={series.kind} /></div>
        {#if series.ordinal}
          <p class="explanation">The spread uses observed categories. A median between two categories does not identify a Bristol type.</p>
        {:else if series.dailyMedian}
          <p class="explanation">Each local day contributes one median. Individual observations retain the provenance of their own source.</p>
        {:else}
          <p class="explanation">Each point represents one local day. Missing values leave gaps.</p>
        {/if}
      {:else if def.kind === 'modeled'}
        <p>Excluded from trends. The estimated value carries its range or an explanation when bounds are unavailable.</p>
      {:else}
        <p>The registry excludes this metric from daily trends.</p>
      {/if}
    </Panel>
  </div>
</div>

<style>
  header,.detail-grid,.side { min-width: 0; }
  .identifier,.path,code { font-family: var(--mono); overflow-wrap: anywhere; }
  .identifier { color: var(--accent); font-size: .85rem; margin: 0 0 .4rem; }
  h1 { font-size: clamp(1.85rem,3.2vw,3.25rem); }
  .description { max-width: 76ch; color: var(--muted); margin: .8rem 0 1.3rem; }
  .metadata { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); margin: 0; padding: .8rem 0; border-block: 1px solid var(--line); gap: .8rem; }
  dt,.label { font-size: .75rem; font-weight: 600; color: var(--muted); }
  dd { margin: .3rem 0 0; }
  .metadata dd { font: .84rem/1.5 var(--mono); }
  .metadata small { color: var(--muted); font-size: .75rem; }
  .detail-grid { display: grid; grid-template-columns: minmax(0,1.4fr) minmax(0,1fr); align-items: start; gap: 1rem; }
  .side { display: grid; gap: 1rem; }
  .fields { margin: 0; }
  .fields > div + div { margin-top: 1rem; padding-top: .8rem; border-top: 1px solid var(--line-soft); }
  .fields dd,.side p,.series { font-size: .9rem; }
  .formula { display: block; padding: .65rem .8rem; background: var(--raised); border-inline-start: 2px solid var(--accent); }
  .inputs { display: flex; flex-wrap: wrap; margin: 0; padding: 0; gap: .35rem; list-style: none; }
  .inputs li { max-width: 100%; padding: .2rem .4rem; border: 1px solid var(--line); border-radius: 4px; font-size: .78rem; }
  .path { display: block; margin-top: .35rem; font-size: .83rem; }
  .sample { margin-block: .65rem .25rem; }
  .explanation { margin-top: .65rem; color: var(--muted); }
  .series { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem; }
  .jump { display: table; font-size: .85rem; margin-top: .65rem; }
  @media(max-width: 1040px) {
    .detail-grid { grid-template-columns: 1fr; }
  }
  @media(max-width: 580px) {
    .metadata { grid-template-columns: repeat(2,minmax(0,1fr)); }
  }
</style>
