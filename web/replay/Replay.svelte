<script lang="ts">
  import type { DerivedDataset, DerivedSession } from '../../src/contracts/derived.ts'
  import { compileForDataset } from '#source/ui-core/replay/compile.ts'
  import { narrativeScript } from '../lib/narrative.ts'
  import ScriptReplay from './ScriptReplay.svelte'
  let { session, dataset, compact = false, preview = false, headingLevel }: {
    session: DerivedSession; dataset: DerivedDataset; compact?: boolean; preview?: boolean; headingLevel?: 2 | 3
  } = $props()
  const compiled = $derived(compileForDataset(session, dataset))
  const result = $derived(compiled.ok ? { ok: true as const, script: narrativeScript(compiled.script, session) } : compiled)
</script>

{#if result.ok}
  {#key result.script}
    <ScriptReplay script={result.script} {session} {compact} {preview} {headingLevel}/>
  {/key}
{:else}
  <section aria-label="Session replay"><svelte:element this={'h' + (headingLevel ?? (compact ? 3 : 2))}>Replay unavailable</svelte:element><p>{result.error}</p></section>
{/if}
