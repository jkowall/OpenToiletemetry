<script lang="ts">
  import { LIMITS, type PlaygroundInputs } from '#source/ui-core/replay/playground.ts'
  import { fmtNum } from '#source/ui-core/replay/describe.ts'
  import Panel from '../../design/Panel.svelte'
  import Slider from '../../design/Slider.svelte'
  import Segmented from '../../design/Segmented.svelte'
  import Tabs from '../../design/Tabs.svelte'
  import Badge from '../../design/Badge.svelte'
  import type { EditInput } from './lab.ts'

  let { inputs, edit, reset }: { inputs: PlaygroundInputs; edit: EditInput; reset: () => void } = $props()
  let tab = $state('stream')
  const sections = [{ value: 'stream', label: 'Stream' }, { value: 'solids', label: 'Stool' }, { value: 'bowl', label: 'Bowl' }]
  const posture = [{ value: 'seated', label: 'Seated' }, { value: 'standing', label: 'Standing' }]
  const shape = ['', 'separate lumps', 'lumpy sausage', 'cracked sausage', 'smooth log', 'soft blobs', 'mushy', 'liquid']
</script>

<Panel>
  <div class="input-head"><h2>Made-up inputs</h2><button type="button" onclick={reset}>Reset</button></div>
  <Tabs label="Input groups" options={sections} bind:value={tab}>
    {#snippet children(group)}
      <div class="fields">
        {#if group === 'stream'}
          <Slider label="Urine volume" {...LIMITS.urineMl} format={n => n + ' mL'} bind:value={() => inputs.urineMl, n => edit('urineMl', n)} />
          <Slider label="Average flow" {...LIMITS.qAvgMlS} format={n => n + ' mL/s'} disabled={!inputs.urineMl} bind:value={() => inputs.qAvgMlS, n => edit('qAvgMlS', n)} />
          <Slider label="Peak flow" {...LIMITS.qMaxMlS} format={n => n + ' mL/s'} disabled={!inputs.urineMl} bind:value={() => inputs.qMaxMlS, n => edit('qMaxMlS', n)} />
          <div class="calc">
            {#if inputs.urineMl > 0}
              <span>Flow time</span> <strong>{fmtNum(inputs.urineMl / inputs.qAvgMlS)} s</strong> <Badge kind="derived" />
              <p>Made-up volume divided by average flow.</p>
            {:else}<p>Add volume to include a stream.</p>{/if}
          </div>
        {:else if group === 'solids'}
          <label class="check"><input type="checkbox" checked={inputs.stool} onchange={e => edit('stool', e.currentTarget.checked)} /> Include stool</label>
          <Slider label="Bristol type" {...LIMITS.bristol} disabled={!inputs.stool} format={n => n + ' · ' + shape[n]} bind:value={() => inputs.bristol, n => edit('bristol', n)} />
          <div class="selects">
            <label>Size class
              <select disabled={!inputs.stool} value={inputs.size} onchange={e => edit('size', e.currentTarget.value as PlaygroundInputs['size'])}>
                <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
              </select>
            </label>
            <label>Buoyancy
              <select disabled={!inputs.stool} value={inputs.buoyancy} onchange={e => edit('buoyancy', e.currentTarget.value as PlaygroundInputs['buoyancy'])}>
                <option value="sinking">Sinking</option><option value="floating">Floating</option><option value="mixed">Mixed</option>
              </select>
            </label>
          </div>
          <Slider label="Paper uses" {...LIMITS.paperWads} disabled={!inputs.stool} format={n => n + (n === 1 ? ' wad' : ' wads')} bind:value={() => inputs.paperWads, n => edit('paperWads', n)} />
          {#if !inputs.stool}<p class="note">Enable stool to include paper in this replay.</p>{/if}
        {:else}
          <Segmented label="Posture" options={posture} bind:value={() => inputs.posture, v => edit('posture', v as PlaygroundInputs['posture'])} />
          <Slider label="Drop height" {...LIMITS.dropHeightCm} format={n => n + ' cm'} bind:value={() => inputs.dropHeightCm, n => edit('dropHeightCm', n)} />
          <p class="note">Drop height sets the distance from the seat to the resting water surface.</p>
        {/if}
      </div>
    {/snippet}
  </Tabs>
</Panel>

<style>
  .input-head { display:flex; flex-wrap:wrap; gap:.65rem; justify-content:space-between; align-items:baseline; margin-bottom:.85rem; }
  .input-head h2 { font-size:1.22rem; }
  .input-head button { font-size:.78rem; padding:.25rem .55rem; }
  .fields { display:grid; gap:1.15rem; }
  .fields :global(input[type=range]) { min-height:1.5rem; }
  .selects { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.65rem; }
  .selects label { display:grid; gap:.25rem; font-size:.82rem; }
  .selects select { min-width:0; }
  .check { display:flex; align-items:center; gap:.4rem; font-size:.85rem; }
  .calc { display:flex; flex-wrap:wrap; align-items:baseline; gap:.35rem .6rem; padding-top:.85rem; border-top:1px solid var(--line-soft); font-size:.85rem; }
  .calc strong { font-family:var(--mono); }
  .calc p { flex-basis:100%; }
  .calc p,.note { color:var(--muted); font-size:.8rem; }
</style>
