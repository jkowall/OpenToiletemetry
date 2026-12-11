<script lang="ts">
  import InputBadge from './InputBadge.svelte'
  import Badge from '../design/Badge.svelte'
  import type { captionParts } from '../lib/narrative.ts'

  let { caption }: { caption: ReturnType<typeof captionParts> } = $props()
</script>

<span class="caption"><span>{caption.text}</span>
  {#if caption.kind === 'input'}<InputBadge/>
  {:else if caption.kind}<Badge kind={caption.kind}/>{/if}
</span>

<style>
  .caption { display:inline-flex; flex-wrap:wrap; align-items:baseline; gap:.15rem .45rem; }
</style>
