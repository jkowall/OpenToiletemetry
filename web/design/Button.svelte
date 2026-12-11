<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { HTMLButtonAttributes } from 'svelte/elements'
  let { children, primary = false, ...attrs }: HTMLButtonAttributes & { primary?: boolean; children: Snippet } = $props()
</script>
<button type="button" class:primary {...attrs}>{@render children()}</button>
