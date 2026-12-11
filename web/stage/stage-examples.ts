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
 * stage; two visits also carry a void, so a stream and a stool share one replay.
 */
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import examples from './stage-examples.json' with { type: 'json' }

export const STAGE_EXAMPLES = examples as unknown as DerivedDataset
