/**
 * Stool examples for the stage geometry tests and the e2e frame fixture. Test-only: the
 * application never imports this module.
 *
 * Every session here is synthetic. They are 13 derived stool visits copied from the demo
 * dataset as it stood before the generator learned the real API shape (the 0.1.0 demo,
 * derived by the current engine), with their raw rows dropped. The stage tests pin
 * geometry to these exact stools (Bristol type, size classes, evacuations, timing and the
 * seed taken from the session id), so they no longer follow fixtures/demo, which is
 * regenerated whenever the synthetic generator changes. Only the stool part matters to the
 * stage. Six of the 13 visits are combined visits (urination and stool) that still carry a
 * measured urine volume (PRE_F1_COMBINED_IDS), so a stream and a stool share one replay.
 * The real account never reports a volume on a visit with stool (probe finding F1), and the
 * demo no longer does. These examples keep the pre-F1 volume on purpose, for geometry only:
 * the stage and frame pins include a stream beside the stool. No test should use them for
 * urine or volume behaviour; those tests pick sessions from fixtures/demo.
 */
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import examples from './stage-examples.json' with { type: 'json' }

export const STAGE_EXAMPLES = examples as unknown as DerivedDataset

/** Combined visits that keep a pre-F1 urine volume, for stream and stool geometry only. */
export const PRE_F1_COMBINED_IDS: readonly string[] = [
  'SE-060543bf-7cd2-0638-b33b-a177a3c5e53f',
  'SE-46c980d7-518e-598c-6c0f-19fbc34e5d4d',
  'SE-917f4d2f-d8bb-08b5-0cf8-9181b07cb389',
  'SE-62ef3061-b846-f263-8acc-1d1dcf5c6e08',
  'SE-332b4a29-6a18-12e4-5585-76d0885bd346',
  'SE-4c73cfdb-5caf-4620-9881-d5505de40d86',
]
