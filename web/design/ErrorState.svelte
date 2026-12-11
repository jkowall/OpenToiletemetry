<script lang="ts">
  let { title, detail, retry, loading = false }: { title: string; detail: string; retry?: () => void; loading?: boolean } = $props()
</script>
<section role="alert"><h2>{title}</h2><p>{detail}</p>{#if retry}<button type="button" disabled={loading} onclick={retry}>Try again</button>{/if}</section>
<style>
  section { padding: var(--space); border: 1px solid var(--line); border-left: 3px solid var(--danger); }
  p { color: var(--muted); margin: .6rem 0; overflow-wrap: anywhere; }
</style>
