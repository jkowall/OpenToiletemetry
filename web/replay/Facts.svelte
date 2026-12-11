<script lang="ts">
  import Reason from '../design/Reason.svelte'
  import InputBadge from './InputBadge.svelte'
  import Badge from '../design/Badge.svelte'
  import { availableLabel } from '../lib/readout.ts'
  import { intervalNote, safeKind, unavailableText, type ReadoutFact } from '../lib/hud.ts'
  let { facts, madeUp = false }: { facts: readonly ReadoutFact[]; madeUp?: boolean } = $props()
</script>

<dl class="facts">
  {#each facts as f, i (i)}
    {@const kind = f.unavailable ? 'unavailable' : safeKind(f.kind, f.value)}
    <div class="fact" data-kind={kind} data-metric={f.id}>
      <dt>{availableLabel(f.label, kind !== 'unavailable')}</dt>
      <dd>
        {#if kind === 'unavailable'}<Reason label={unavailableText(f.value)} />
        {:else}
          <span class="value">{f.value}</span>
          {#if madeUp && kind === 'measured'}<InputBadge/>
          {:else}<Badge {kind} />{/if}
          {#if intervalNote(f)}<small>{intervalNote(f)}</small>{/if}
        {/if}
      </dd>
    </div>
  {/each}
</dl>
<style>
  .facts { margin:0; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 13rem),1fr)); border:1px solid var(--line); background:var(--surface); }
  .fact { padding:.65rem .85rem; min-width:0; box-shadow:inset 0 -1px var(--line-soft); }
  dt { font-size:.75rem; color:var(--muted); margin-bottom:.25rem; }
  dd { margin:0; display:flex; align-items:baseline; flex-wrap:wrap; gap:.25rem .5rem; font-size:.88rem; }
  .value { font:500 .87rem/1.4 var(--mono); overflow-wrap:anywhere; }
  small { flex-basis:100%; color:var(--muted); font-size:.73rem; }
</style>
