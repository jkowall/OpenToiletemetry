<script lang="ts">
  import { asKind, kindLabel, KIND_LETTER } from '#source/ui-core/lib/format.ts'
  // src: the field that supplied a measured value (MetricValue.src); user-input.* reads as entered by you.
  let { kind, src }: { kind: unknown; src?: unknown } = $props()
  const k = $derived(asKind(kind))
</script>
<span class="badge {k}" data-kind={k} title={kindLabel(kind, src)}>
  <b aria-hidden="true">{KIND_LETTER[k]}</b><span>{k}</span>
</span>
<style>
  .badge { display: inline-flex; align-items: center; gap: .26rem; color: var(--measured); white-space: nowrap; vertical-align: middle; font: 500 .72rem/1.2 var(--sans); letter-spacing: normal; }
  .derived { color: var(--derived); }
  .modeled { color: var(--modeled); }
  b { display: inline-grid; place-items: center; min-width: 1.12em; min-height: 1.23em; padding-inline: .13em; font: 650 .65rem/1 var(--mono); border: 1px solid currentColor; border-radius: 2px; }
  .modeled b { border-style: dashed; }
</style>
