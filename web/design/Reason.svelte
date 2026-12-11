<script lang="ts">
  let { reason, label = 'unavailable' }: { reason?: string | null; label?: string } = $props()
</script>
<span class="missing"><span>{label}</span>{#if reason}<small>{reason}</small>{/if}</span>
<style>
  .missing { display: inline-flex; flex-direction: column; color: var(--muted); overflow-wrap: anywhere; }
  small { font: .76rem/1.4 var(--sans); }
</style>
