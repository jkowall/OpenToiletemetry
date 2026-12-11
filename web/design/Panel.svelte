<script lang="ts">
  import type { Snippet } from 'svelte'
  let { title, children }: { title?: string; children: Snippet } = $props()
</script>
<section class="panel" aria-label={title}>{#if title}<h2>{title}</h2>{/if}{@render children()}</section>
<style>
  .panel { min-width: 0; padding: var(--space); border: 1px solid var(--line-soft); border-radius: var(--radius); background: var(--surface); }
  h2 { margin-bottom: 1rem; }
</style>
