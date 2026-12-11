<script lang="ts">
  import { onMount, type Snippet } from 'svelte'
  import type { MetricKind } from '../../src/contracts/derived.ts'
  import type { Palette } from '#source/ui-core/lib/theme.ts'
  import { chartPalette } from './chart-theme.ts'
  import Badge from './Badge.svelte'
  import DataTable from './DataTable.svelte'
  import type { TableCell } from '../lib/table.ts'

  let { title, summary, headers, rows, caption, kind, build, children }: {
    title: string; summary: string; headers: string[]; rows: TableCell[][]; caption?: string; kind?: MetricKind;
    build?: (ctx: { width: number; palette: Palette }) => Element | null; children?: Snippet
  } = $props()
  const headingId = $props.id()
  let host: HTMLDivElement | undefined = $state()
  let width = $state(0)
  let light = $state(false)
  let failed = $state(false)
  onMount(() => {
    const sync = () => { light = document.documentElement.dataset.theme === 'light' }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  })
  $effect(() => {
    if (!host || !build || width < 1) return
    try {
      const plot = build({ width: Math.floor(width), palette: chartPalette(light) })
      if (plot) {
        for (const link of plot.querySelectorAll('svg a')) link.setAttribute('tabindex', '-1')
        host.replaceChildren(plot)
      } else host.replaceChildren()
      failed = !plot
    } catch {
      host.replaceChildren()
      failed = true
    }
  })
</script>
<section aria-labelledby={headingId}>
  <header><h2 id={headingId}>{title}</h2>{#if kind}<Badge {kind} />{/if}</header>
  {#if build}<div class="plot" bind:this={host} bind:clientWidth={width}></div>{:else if children}{@render children()}{/if}
  {#if failed}<p role="status">Chart unavailable. Read the values in the data table below.</p>{/if}
  <p>{summary}</p>
  <details><summary>View data as a table</summary><DataTable caption={caption ?? title} regionLabel={title + ' data table'} {headers} {rows} /></details>
</section>
<style>
  section { padding: var(--space); min-width: 0; background: var(--surface); border: 1px solid var(--line-soft); border-radius: var(--radius); }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem .8rem; margin-bottom: 1rem; }
  .plot { min-width: 0; }
  .plot :global(svg) { max-width: 100%; height: auto; }
  .plot :global(svg text) { font-family: var(--mono); }
  p, details { margin-top: .65rem; font-size: .82rem; color: var(--muted); }
  summary { color: var(--accent); }
</style>
