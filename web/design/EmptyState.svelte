<script lang="ts">
  import type { Snippet } from 'svelte'
  let { title, detail, children }: { title: string; detail?: string; children?: Snippet } = $props()
</script>
<section class="empty">
  <h2>{title}</h2>
  {#if detail}<p>{detail}</p>{/if}
  {#if children}{@render children()}{/if}
</section>
<style>
  .empty { padding: var(--space); border: 1px dashed var(--line); border-radius: var(--radius); }
  .empty p { margin-top: .55rem; color: var(--muted); max-width: 66ch; }
</style>
