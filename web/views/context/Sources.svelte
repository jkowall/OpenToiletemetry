<script lang="ts">
  import type { ContextBundle } from '../../../src/contracts/context.ts'
  import Icon from '../../design/Icon.svelte'
  import { connectors, sourceInventory } from './sources.ts'

  let { bundle }: { bundle: ContextBundle | null } = $props()
  const sources = $derived(sourceInventory(bundle))
</script>

<section class="sources" aria-label="Context sources">
  {#if sources.length}
    <h2>Sources in this bundle</h2>
    <div class="files">
      {#each sources as s (s.id)}
        <article>
          <div class="symbol"><Icon name="context" size={18} /></div>
          <div><h3>{s.name}</h3><code>{s.id}</code><p>{s.metrics.join(' · ')}</p>
            <small>{s.detail}</small>
          </div>
        </article>
      {/each}
    </div>
  {/if}
  <details open={!bundle}>
    <summary>Connector setup and data destinations</summary>
    <p>Connectors run on demand from the CLI. Each writes <code>context/&lt;source&gt;/data.json</code> in your data folder.
      This page reads their combined output from <code>./data/context.json</code> on this origin.</p>
    <div class="setup">
      {#each connectors as c (c.id)}
        <article><h3>{c.name}</h3><p>{c.detail}</p><code class="cmd">{c.command}</code></article>
      {/each}
    </div>
  </details>
</section>

<style>
  .sources { min-width: 0; }
  h2 { margin-bottom: .85rem; }
  .files,.setup { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,16rem),1fr)); gap: .75rem; }
  .files article,.setup article { border: 1px solid var(--line-soft); border-radius: var(--radius); padding: 1rem; min-width: 0; background: var(--surface); overflow-wrap: anywhere; }
  .files article { display: flex; align-items: start; gap: .8rem; }
  .symbol { display: grid; place-items: center; width: 2.15rem; height: 2.15rem; border: 1px solid var(--line); border-radius: 5px; background: var(--raised); color: var(--accent); flex: none; }
  h3 { font-size: .96rem; }
  p,small { color: var(--muted); font-size: .84rem; }
  article code { font-size: .75rem; }
  article small,.cmd { display: block; margin-top: .6rem; }
  .files article p { color: var(--text); margin-top: .4rem; }
  details { margin-top: 1rem; padding: .7rem 0; border-top: 1px solid var(--line); }
  details[open] > p { max-width: 75ch; margin-bottom: .9rem; }
  summary { color: var(--accent); font-size: .88rem; font-weight: 600; }
  .cmd { padding: .45rem .6rem; background: var(--bg); border-radius: 4px; }
</style>
