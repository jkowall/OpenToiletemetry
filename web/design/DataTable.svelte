<script lang="ts">
  import type { TableCell } from '../lib/table.ts'
  let { caption, regionLabel, headers, rows }: { caption: string; regionLabel?: string; headers: string[]; rows: TableCell[][] } = $props()
  let limit = $state(100)
</script>
<!-- The scroll region needs keyboard focus on browsers without automatic scroll-container focus. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="table-window" role="region" aria-label={regionLabel ?? caption + ' data table'} tabindex="0">
  <table><caption>{caption}</caption><thead><tr>{#each headers as h}<th scope="col">{h}</th>{/each}</tr></thead>
    <tbody>{#each rows.slice(0, limit) as row}
      <tr>{#each headers as _, i}
        {@const cell = row[i]}
        <td>
          {#if cell && typeof cell === 'object'}
            {#if typeof cell.href === 'string' && cell.href.startsWith('#/')}<a href={cell.href}>{cell.label}</a>{/if}
          {:else}{cell ?? ''}{/if}
        </td>
      {/each}</tr>
    {/each}</tbody>
  </table>
</div>
{#if rows.length > limit}<button type="button" onclick={() => limit += 100}>Show more rows of {caption}</button>{/if}
<style>
  .table-window { max-width: 100%; overflow: auto; }
  table { width: 100%; border-collapse: collapse; font: .82rem/1.5 var(--mono); }
  caption { text-align: left; padding: .45rem 0; color: var(--muted); font-family: var(--sans); }
  th,td { text-align: start; vertical-align: top; padding: .55rem .65rem; border-bottom: 1px solid var(--line-soft); }
  th { color: var(--muted); font: 600 .74rem var(--sans); background: var(--raised); }
  td { overflow-wrap: anywhere; }
  button { margin-top: .6rem; }
</style>
