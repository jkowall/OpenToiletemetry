/** HON-06, MARK-01: the replay disclaimer takes its wording from src/contracts/legal.ts. */
import { describe, expect, it } from 'vitest'
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../contracts/legal.ts'
import { DISCLAIMER } from './index.ts'

describe('replay disclaimer', () => {
  it('is the reconstruction note plus the short non-affiliation line, naming all four parties', () => {
    expect(DISCLAIMER).toBe(`${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`)
    for (const party of ['Throne Science', 'OpenTelemetry', 'CNCF', 'Linux Foundation']) expect(DISCLAIMER).toContain(party)
    expect(DISCLAIMER).not.toContain(String.fromCharCode(0x2014))
  })
})
