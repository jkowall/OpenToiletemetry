<script lang="ts">
  import type { DerivedSession, MetricDef } from '../../../src/contracts/derived.ts'
  import { sessionDuration } from './records.ts'
  import Reason from '../../design/Reason.svelte'
  import Badge from '../../design/Badge.svelte'

  let { session, def }: { session: DerivedSession; def?: MetricDef } = $props()
  const duration = $derived(sessionDuration(session, def))
</script>
{#if duration.kind}
  {duration.text}{' '}<Badge kind={duration.kind} />
{:else}
  <Reason label={duration.text} reason={duration.reason} />
{/if}
